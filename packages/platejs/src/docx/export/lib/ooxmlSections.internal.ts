import {
  PX_TO_TWIPS,
  type ResolvedDocxSection,
} from '../../internal/pageLayout';
import {
  el,
  raw,
  xmlDocument,
  type XmlChild,
  type XmlRaw,
} from '../../internal/xmlWriter';
import type { CompiledBlock, CompiledDocxDocument } from './compileAst';
import { buildBlocksXml } from './ooxmlBlocks.internal';
import type {
  BuildOoxmlOptions,
  OoxmlBuildContext,
} from './ooxmlContext.internal';
import {
  MIN_NARROWED_WIDTH,
  NS,
  type ResolvedMargins,
} from './ooxmlPageContext.internal';
import {
  buildLineNumbersXml,
  buildWatermarkParagraphXml,
  isActiveWatermark,
} from './ooxmlReviewWalkers.internal';

export type BuiltDocumentSections = Readonly<{
  bodyChildMainBlockIndices: Array<number | null>;
  documentXml: string;
  headerFooterParts: Map<string, string>;
}>;

const injectSectPrIntoParagraph = (
  paragraphXml: XmlRaw,
  sectionPr: XmlRaw
): XmlRaw | null => {
  const xmlStr = paragraphXml.xml;

  if (
    (!xmlStr.startsWith('<w:p>') && !xmlStr.startsWith('<w:p ')) ||
    !xmlStr.endsWith('</w:p>')
  ) {
    return null;
  }
  const openEnd = xmlStr.indexOf('>');

  if (openEnd === -1) return null;
  const afterOpen = xmlStr.slice(openEnd + 1);

  if (afterOpen.startsWith('<w:pPr>') || afterOpen.startsWith('<w:pPr ')) {
    let depth = 0;
    let cursor = openEnd + 1;

    while (cursor < xmlStr.length) {
      const nextOpen = xmlStr.indexOf('<w:pPr', cursor);
      const nextClose = xmlStr.indexOf('</w:pPr>', cursor);

      if (nextClose === -1) return null;
      if (nextOpen !== -1 && nextOpen < nextClose) {
        const ch = xmlStr[nextOpen + 6];

        if (ch === '>' || ch === ' ') {
          const selfEnd = xmlStr.indexOf('>', nextOpen);

          if (selfEnd !== -1 && xmlStr[selfEnd - 1] !== '/') depth += 1;
        }
        cursor = nextOpen + 6;
      } else {
        depth -= 1;
        if (depth === 0) {
          const pPrBody = xmlStr.slice(openEnd + 1, nextClose);

          // Never inject a second <w:sectPr> into one <w:pPr>; caller emits a carrier <w:p>.
          if (pPrBody.includes('<w:sectPr')) return null;

          // ECMA-376 CT_PPr requires <w:sectPr> strictly before <w:pPrChange>.
          const pPrChangeIdx = pPrBody.indexOf('<w:pPrChange');
          const insertAt =
            pPrChangeIdx !== -1 ? openEnd + 1 + pPrChangeIdx : nextClose;

          return raw(
            `${xmlStr.slice(0, insertAt)}${sectionPr.xml}${xmlStr.slice(insertAt)}`
          );
        }
        cursor = nextClose + 8;
      }
    }

    return null;
  }

  return raw(
    `${xmlStr.slice(0, openEnd + 1)}<w:pPr>${sectionPr.xml}</w:pPr>${afterOpen}`
  );
};

const buildPageSizeAndMarginsXml = (
  pageWidth: number,
  pageHeight: number,
  orientation: 'landscape' | 'portrait',
  margins: ResolvedMargins,
  lineNumbers: BuildOoxmlOptions['lineNumbers']
): XmlChild[] => [
  el('w:pgSz', {
    'w:h': pageHeight,
    'w:orient': orientation,
    'w:w': pageWidth,
  }),
  el('w:pgMar', {
    'w:bottom': margins.bottom,
    'w:footer': margins.footer,
    'w:gutter': margins.gutter,
    'w:header': margins.header,
    'w:left': margins.left,
    'w:right': margins.right,
    'w:top': margins.top,
  }),
  buildLineNumbersXml(lineNumbers),
];

export const buildDocumentAndSections = (
  ctx: OoxmlBuildContext,
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
): BuiltDocumentSections => {
  const bodyChildMainBlockIndices: Array<number | null> = [];
  const bodyBlocksXml = buildBlocksXml(
    ctx,
    compiled.blocks,
    {
      inQuote: false,
      maximumWidth: ctx.availableDocumentSpace,
      relTarget: 'document',
    },
    (block, count) => {
      for (let i = 0; i < count; i += 1) {
        bodyChildMainBlockIndices.push(block.mainBlockIndex ?? null);
      }
    }
  );
  const bodyContent = bodyBlocksXml.length > 0 ? bodyBlocksXml : [el('w:p')];

  if (bodyBlocksXml.length === 0) bodyChildMainBlockIndices.push(null);

  const headerFooterParts = new Map<string, string>();
  const storyPartRelByKey = new Map<string, string>();
  let nextHeaderIndex = 1;
  let nextFooterIndex = options.pageNumber ? 2 : 1;
  const activeWatermark = isActiveWatermark(options.watermark)
    ? options.watermark
    : undefined;
  let watermarkShapeCount = 0;

  const registerHeaderFooterPart = (
    kind: 'footer' | 'header',
    partFileName: string,
    blocks: readonly CompiledBlock[],
    sectionWidthTwips: number
  ): string => {
    const storyBlocksXml = buildBlocksXml(ctx, blocks, {
      inQuote: false,
      maximumWidth: sectionWidthTwips,
      relTarget: partFileName,
    });

    // Word draws a watermark from every header part, so each one carries it.
    if (kind === 'header' && activeWatermark) {
      watermarkShapeCount += 1;
      storyBlocksXml.unshift(
        buildWatermarkParagraphXml(activeWatermark, watermarkShapeCount)
      );
    }

    headerFooterParts.set(
      `word/${partFileName}`,
      xmlDocument(
        el(
          kind === 'header' ? 'w:hdr' : 'w:ftr',
          {
            'xmlns:a': NS.a,
            'xmlns:m': NS.m,
            'xmlns:o': NS.o,
            'xmlns:pic': NS.pic,
            'xmlns:r': NS.r,
            'xmlns:v': NS.v,
            'xmlns:ve': NS.ve,
            'xmlns:w': NS.w,
            'xmlns:w10': NS.w10,
            'xmlns:wp': NS.wp,
          },
          storyBlocksXml.length > 0 ? storyBlocksXml : [el('w:p')]
        )
      )
    );
    const relId = ctx.addRel(
      'document',
      kind === 'header' ? NS.headers : NS.footers,
      partFileName,
      'Internal'
    );

    ctx.extraOverrides.push({
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`,
      partName: `/word/${partFileName}`,
    });

    return relId;
  };

  const ensureStoryHeaderFooterRel = (
    kind: 'footer' | 'header',
    rootKey: string,
    sectionWidthTwips: number
  ): string | undefined => {
    const blocks = compiled.storyBlocks?.get(rootKey);

    if (!blocks) return undefined;
    const cacheKey = `${kind}:${rootKey}`;
    const existing = storyPartRelByKey.get(cacheKey);

    if (existing) return existing;
    let partFileName: string;

    if (kind === 'header') {
      partFileName = `header${nextHeaderIndex}.xml`;
      nextHeaderIndex += 1;
    } else {
      partFileName = `footer${nextFooterIndex}.xml`;
      nextFooterIndex += 1;
    }
    const relId = registerHeaderFooterPart(
      kind,
      partFileName,
      blocks,
      sectionWidthTwips
    );

    storyPartRelByKey.set(cacheKey, relId);

    return relId;
  };

  let watermarkHeaderRelId: string | undefined;
  const ensureWatermarkHeaderRelId = (
    sectionWidthTwips: number
  ): string | undefined => {
    if (!activeWatermark) return undefined;
    watermarkHeaderRelId ??= registerHeaderFooterPart(
      'header',
      'headerWatermark.xml',
      [],
      sectionWidthTwips
    );

    return watermarkHeaderRelId;
  };

  const buildSectionPrXml = (section: ResolvedDocxSection): XmlRaw => {
    const sectionContentWidth = Math.max(
      MIN_NARROWED_WIDTH,
      section.pageWidth - section.margins.left - section.margins.right
    );
    const headerRefs: XmlChild[] = [];
    const footerRefs: XmlChild[] = [];

    for (const slot of ['default', 'first', 'even'] as const) {
      const hRoot = section.headerRoots?.[slot];
      const slotShown =
        slot === 'default' ||
        (slot === 'first' && section.differentFirstPage) ||
        (slot === 'even' && ctx.hasEvenHeaderOrFooter);
      const hRelId = hRoot
        ? ensureStoryHeaderFooterRel('header', hRoot, sectionContentWidth)
        : slotShown
          ? ensureWatermarkHeaderRelId(sectionContentWidth)
          : undefined;

      if (hRelId) {
        headerRefs.push(
          el('w:headerReference', { 'r:id': hRelId, 'w:type': slot })
        );
      }
      const fRoot = section.footerRoots?.[slot];
      const fRelId = fRoot
        ? ensureStoryHeaderFooterRel('footer', fRoot, sectionContentWidth)
        : undefined;

      if (fRelId) {
        footerRefs.push(
          el('w:footerReference', { 'r:id': fRelId, 'w:type': slot })
        );
      }
    }
    const genFooterRelId = !section.footerRoots?.default
      ? ctx.ensureGeneratedFooterRelId()
      : undefined;

    if (genFooterRelId) {
      footerRefs.push(
        el('w:footerReference', { 'r:id': genFooterRelId, 'w:type': 'default' })
      );
    }

    return el('w:sectPr', undefined, [
      ...headerRefs,
      ...footerRefs,
      section.breakType ? el('w:type', { 'w:val': section.breakType }) : null,
      ...buildPageSizeAndMarginsXml(
        section.pageWidth,
        section.pageHeight,
        section.orientation,
        section.margins,
        options.lineNumbers
      ),
      section.pageNumbering?.startAt !== undefined
        ? el('w:pgNumType', { 'w:start': section.pageNumbering.startAt })
        : null,
      section.columns && section.columns.count >= 2
        ? el('w:cols', {
            'w:num': section.columns.count,
            ...(section.columns.separator ? { 'w:sep': '1' } : {}),
            ...(section.columns.spacePx !== undefined
              ? { 'w:space': Math.round(section.columns.spacePx * PX_TO_TWIPS) }
              : {}),
          })
        : null,
      section.differentFirstPage ? el('w:titlePg') : null,
    ]);
  };

  let finalBodyContent: XmlRaw[] = bodyContent;
  let sectPr: XmlRaw;
  const { resolvedSections } = ctx;
  const lastResolvedSection = resolvedSections?.at(-1);

  if (resolvedSections && lastResolvedSection) {
    const nonFinalSections = resolvedSections.slice(0, -1);

    sectPr = buildSectionPrXml(lastResolvedSection);
    if (nonFinalSections.length > 0) {
      finalBodyContent = [...bodyContent];
      const nextMainBlockIndices = [...bodyChildMainBlockIndices];
      let insertedOffset = 0;

      for (const section of nonFinalSections) {
        const targetBlockIdx = section.afterBlockIndex ?? 0;
        let lastChildIdx = -1;

        for (let i = 0; i < nextMainBlockIndices.length; i += 1) {
          const blockIdx = nextMainBlockIndices[i];

          if (blockIdx !== null && blockIdx <= targetBlockIdx) lastChildIdx = i;
        }
        const sectionPrXml = buildSectionPrXml(section);
        const patched =
          lastChildIdx >= 0
            ? injectSectPrIntoParagraph(
                finalBodyContent[lastChildIdx],
                sectionPrXml
              )
            : null;

        if (patched) {
          finalBodyContent[lastChildIdx] = patched;
        } else {
          let insertPos = lastChildIdx >= 0 ? lastChildIdx + 1 : insertedOffset;

          if (lastChildIdx >= 0) {
            while (
              insertPos < nextMainBlockIndices.length &&
              nextMainBlockIndices[insertPos] === null
            ) {
              insertPos += 1;
            }
          }
          finalBodyContent.splice(
            insertPos,
            0,
            el('w:p', undefined, [el('w:pPr', undefined, [sectionPrXml])])
          );
          nextMainBlockIndices.splice(insertPos, 0, null);
          insertedOffset += 1;
        }
      }
      bodyChildMainBlockIndices.length = 0;
      bodyChildMainBlockIndices.push(...nextMainBlockIndices);
    }
  } else {
    const watermarkRelId = ensureWatermarkHeaderRelId(
      ctx.pageWidth - ctx.margins.left - ctx.margins.right
    );
    const genFooterRelId = ctx.ensureGeneratedFooterRelId();

    sectPr = el('w:sectPr', undefined, [
      watermarkRelId
        ? el('w:headerReference', {
            'r:id': watermarkRelId,
            'w:type': 'default',
          })
        : null,
      genFooterRelId
        ? el('w:footerReference', {
            'r:id': genFooterRelId,
            'w:type': 'default',
          })
        : null,
      ...buildPageSizeAndMarginsXml(
        ctx.pageWidth,
        ctx.pageHeight,
        ctx.orientation,
        ctx.margins,
        options.lineNumbers
      ),
    ]);
  }

  return {
    bodyChildMainBlockIndices,
    documentXml: xmlDocument(
      el(
        'w:document',
        {
          'xmlns:a': NS.a,
          'xmlns:cdr': NS.cdr,
          'xmlns:m': NS.m,
          'xmlns:o': NS.o,
          'xmlns:pic': NS.pic,
          'xmlns:r': NS.r,
          'xmlns:v': NS.v,
          'xmlns:ve': NS.ve,
          'xmlns:vt': NS.vt,
          'xmlns:w': NS.w,
          'xmlns:w10': NS.w10,
          'xmlns:wne': NS.wne,
          'xmlns:wp': NS.wp,
        },
        [el('w:body', undefined, [...finalBodyContent, sectPr])]
      )
    ),
    headerFooterParts,
  };
};
