import type { DocxBlockProps } from '../../internal/docxMappingTypes.internal';
import {
  wordAttr,
  wordChild,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  classifyStyle,
  drawsParagraphProperties,
  parseWordStylesSheet,
  setsAnyShading,
  toggleState,
  type RawStyle,
  type WordDroppedFeature,
  type WordStyleSemantic,
} from './wordStyleClassify.internal';
import {
  finalizeRunStyle,
  mergeRunFormat,
  readParagraphPr,
  readRunPr,
  type PartialParagraphFormat,
  type PartialRunFormat,
  type ResolvedRunStyle,
} from './wordStyleProps.internal';

export type ResolvedParagraphStyle = Readonly<{
  align?: DocxBlockProps['align'];
  dropped: readonly WordDroppedFeature[];
  firstLineIndentPx?: number;
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  indentEndPx?: number;
  indentPx?: number;
  isBlockquote: boolean;
  isCodeBlock: boolean;
  lineHeight?: number;
  paragraphStyleId?: string;
  spaceAfterPx?: number;
  spaceBeforePx?: number;
  styleRunFormat: PartialRunFormat;
}>;

export type WordStyleIndex = Readonly<{
  hasTableStyleShading: (styleId: string | undefined) => boolean;
  isPresentationTableStyle: (styleId: string | undefined) => boolean;
  mayParagraphDraw: (styleId: string | undefined) => boolean;
  resolveParagraph: (
    pPr: XmlElement | undefined,
    isListItem: boolean
  ) => ResolvedParagraphStyle;
  resolveRun: (
    rPr: XmlElement | undefined,
    paragraphStyle: ResolvedParagraphStyle,
    inHyperlink: boolean,
    containerBackgroundHex?: string
  ) => ResolvedRunStyle;
}>;

const applyCharSemantic = (
  format: PartialRunFormat,
  semantic: WordStyleSemantic | undefined
): void => {
  if (semantic?.kind === 'code' || semantic?.kind === 'code-kbd') {
    format.code = true;
  }
  if (semantic?.kind === 'kbd' || semantic?.kind === 'code-kbd') {
    format.kbd = true;
  }
};

/**
 * Parse `word/styles.xml` into an inheritance-resolving index supporting
 * `docDefaults` -> `styles.xml` `basedOn` chains -> direct `pPr`/`rPr`.
 */
export const createWordStyleIndex = (
  stylesDoc: XmlDocument | undefined
): WordStyleIndex => {
  const {
    defaultCharacterStyleId,
    defaultParagraphStyleId,
    defaultTableStyleId,
    docDefaultsPPr,
    docDefaultsRPr,
    stylesById,
  } = parseWordStylesSheet(stylesDoc);

  const collectChain = (startId: string | undefined): RawStyle[] => {
    const chain: RawStyle[] = [];
    const seen = new Set<string>();
    let current = startId;

    while (current && !seen.has(current)) {
      seen.add(current);
      const style = stylesById.get(current);

      if (!style) break;
      chain.push(style);
      current = style.basedOn;
    }

    return chain.reverse();
  };

  const tableShadingCache = new Map<string, boolean>();
  const hasTableStyleShading = (styleId: string | undefined): boolean => {
    const resolvedId =
      styleId ??
      (defaultTableStyleId && defaultTableStyleId !== 'TableNormal'
        ? defaultTableStyleId
        : undefined);

    if (!resolvedId) return false;
    const cached = tableShadingCache.get(resolvedId);

    if (cached !== undefined) return cached;
    const result = collectChain(resolvedId).some(
      (style) =>
        style.semantic?.kind !== 'presentation-look' &&
        setsAnyShading(style.styleElement)
    );

    tableShadingCache.set(resolvedId, result);

    return result;
  };
  const isPresentationTableStyle = (styleId: string | undefined): boolean =>
    styleId !== undefined &&
    stylesById.get(styleId)?.semantic?.kind === 'presentation-look';

  const paragraphDrawsCache = new Map<string, boolean>();
  const docDefaultsDraws = drawsParagraphProperties(docDefaultsPPr);
  const mayParagraphDraw = (styleId: string | undefined): boolean => {
    if (docDefaultsDraws) return true;
    const targetId = styleId ?? defaultParagraphStyleId;

    if (!targetId) return false;
    const cached = paragraphDrawsCache.get(targetId);

    if (cached !== undefined) return cached;
    const result = !stylesById.has(targetId)
      ? true
      : collectChain(targetId).some((item) =>
          drawsParagraphProperties(item.pPr)
        );

    paragraphDrawsCache.set(targetId, result);

    return result;
  };

  const docDefaultVanish = Boolean(
    toggleState(wordChild(docDefaultsRPr, 'vanish'))
  );
  const docDefaultWebHidden = Boolean(
    toggleState(wordChild(docDefaultsRPr, 'webHidden'))
  );
  const resolveChainHidden = (
    chain: readonly RawStyle[],
    base: Readonly<{ vanish: boolean; webHidden: boolean }>
  ): { vanish: boolean; webHidden: boolean } => {
    let { vanish, webHidden } = base;

    for (const style of chain) {
      if (!style.rPr) continue;
      const v = toggleState(wordChild(style.rPr, 'vanish'));
      const w = toggleState(wordChild(style.rPr, 'webHidden'));

      if (v !== undefined) vanish = v;
      if (w !== undefined) webHidden = w;
    }

    return { vanish, webHidden };
  };

  const resolveParagraph = (
    pPr: XmlElement | undefined,
    isListItem: boolean
  ): ResolvedParagraphStyle => {
    const styleId = wordAttr(wordChild(pPr, 'pStyle'), 'val');
    const chain = collectChain(styleId);
    const paraHidden = resolveChainHidden(
      styleId !== undefined ? chain : collectChain(defaultParagraphStyleId),
      { vanish: docDefaultVanish, webHidden: docDefaultWebHidden }
    );

    let headingLevel: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
    let isBlockquote = false;
    let isCodeBlock = false;
    const applyBlockSemantic = (semantic: WordStyleSemantic | undefined) => {
      if (semantic?.kind === 'heading') headingLevel = semantic.level;
      else if (semantic?.kind === 'blockquote') isBlockquote = true;
      else if (semantic?.kind === 'codeBlock') isCodeBlock = true;
    };

    const mergedP: PartialParagraphFormat = {};
    let mergedStyleRun: PartialRunFormat = {
      vanish: paraHidden.vanish,
      webHidden: paraHidden.webHidden,
    };

    for (const style of chain) {
      applyBlockSemantic(style.semantic);
      // Built-in structural styles carry presentation look, not direct user marks.
      const isStructural = style.semantic !== undefined;

      if (style.pPr) {
        const part = readParagraphPr(style.pPr, isListItem);

        if (!isStructural) {
          const prevIndentAttrs = mergedP.indentUnsupportedAttrs;

          Object.assign(mergedP, part);
          if (prevIndentAttrs || part.indentUnsupportedAttrs) {
            mergedP.indentUnsupportedAttrs = {
              ...prevIndentAttrs,
              ...part.indentUnsupportedAttrs,
            };
          }
        } else if (part.hasBackground) {
          mergedP.hasBackground = true;
        }
      }
      if (style.rPr && !isStructural) {
        mergedStyleRun = mergeRunFormat(
          mergedStyleRun,
          readRunPr(style.rPr, true),
          false
        );
      }
    }

    if (styleId && chain.length === 0) {
      applyBlockSemantic(classifyStyle(styleId, undefined, pPr, false));
    }

    if (headingLevel === undefined) {
      const outline = wordAttr(wordChild(pPr, 'outlineLvl'), 'val');

      if (outline !== undefined) {
        const level = Number(outline) + 1;

        if (Number.isInteger(level) && level >= 1 && level <= 6) {
          headingLevel = level as 1 | 2 | 3 | 4 | 5 | 6;
        }
      }
    }

    const directP = readParagraphPr(pPr, isListItem);
    mergedStyleRun.vanish = paraHidden.vanish;
    mergedStyleRun.webHidden = paraHidden.webHidden;
    const hasUnsupportedIndent = Object.values({
      ...mergedP.indentUnsupportedAttrs,
      ...directP.indentUnsupportedAttrs,
    }).some(Boolean);
    const finalP: PartialParagraphFormat = {
      ...mergedP,
      ...directP,
      hasBackground: Boolean(mergedP.hasBackground || directP.hasBackground),
    };
    const dropped: WordDroppedFeature[] = [];

    if (!isCodeBlock) {
      if (finalP.alignUnsupported) dropped.push('alignment');
      if (finalP.hasBackground) dropped.push('background-color');
      if (hasUnsupportedIndent) dropped.push('indent');
      if (finalP.lineHeightUnsupported) dropped.push('line-height');
    }

    const layoutProps = isCodeBlock
      ? {}
      : {
          ...(finalP.firstLineIndentPx !== undefined &&
          finalP.firstLineIndentPx !== 'unset'
            ? { firstLineIndentPx: finalP.firstLineIndentPx }
            : {}),
          ...(finalP.indentEndPx !== undefined && finalP.indentEndPx !== 'unset'
            ? { indentEndPx: finalP.indentEndPx }
            : {}),
          ...(finalP.indentPx !== undefined && finalP.indentPx !== 'unset'
            ? { indentPx: finalP.indentPx }
            : {}),
          ...(finalP.lineHeight !== undefined
            ? { lineHeight: finalP.lineHeight }
            : {}),
          ...(finalP.spaceAfterPx !== undefined
            ? { spaceAfterPx: finalP.spaceAfterPx }
            : {}),
          ...(finalP.spaceBeforePx !== undefined
            ? { spaceBeforePx: finalP.spaceBeforePx }
            : {}),
        };

    return {
      ...(finalP.align && finalP.align !== 'unset'
        ? { align: finalP.align }
        : {}),
      dropped,
      ...(headingLevel === undefined ? {} : { headingLevel }),
      isBlockquote,
      isCodeBlock,
      ...layoutProps,
      ...(styleId ? { paragraphStyleId: styleId } : {}),
      styleRunFormat: mergedStyleRun,
    };
  };

  const resolveRun = (
    rPr: XmlElement | undefined,
    paragraphStyle: ResolvedParagraphStyle,
    inHyperlink: boolean,
    containerBackgroundHex?: string
  ): ResolvedRunStyle => {
    const rStyleId = wordAttr(wordChild(rPr, 'rStyle'), 'val');
    const charChain = collectChain(rStyleId);
    const charHidden = resolveChainHidden(
      rStyleId !== undefined
        ? charChain
        : collectChain(defaultCharacterStyleId),
      {
        vanish: Boolean(paragraphStyle.styleRunFormat.vanish),
        webHidden: Boolean(paragraphStyle.styleRunFormat.webHidden),
      }
    );
    const directVanish = toggleState(wordChild(rPr, 'vanish'));
    const directWebHidden = toggleState(wordChild(rPr, 'webHidden'));
    let format: PartialRunFormat = { ...paragraphStyle.styleRunFormat };
    let nameValPrefixWarning = false;

    for (const style of charChain) {
      if (style.nameHasValPrefixNamespace) nameValPrefixWarning = true;
      if (
        style.semantic?.kind === 'code' ||
        style.semantic?.kind === 'kbd' ||
        style.semantic?.kind === 'code-kbd'
      ) {
        applyCharSemantic(format, style.semantic);
      } else if (style.semantic === undefined && style.rPr) {
        format = mergeRunFormat(format, readRunPr(style.rPr, true), false);
      } else if (style.rPr) {
        const vanish = toggleState(wordChild(style.rPr, 'vanish'));
        const webHidden = toggleState(wordChild(style.rPr, 'webHidden'));

        if (vanish !== undefined || webHidden !== undefined) {
          format.hidden = Boolean(vanish || webHidden);
        }
      }
    }

    if (rStyleId && charChain.length === 0) {
      applyCharSemantic(
        format,
        classifyStyle(rStyleId, undefined, undefined, false)
      );
    }

    // OOXML XOR toggles apply against style toggles on direct run properties.
    const resolved = mergeRunFormat(format, readRunPr(rPr, true), true);

    if (
      (directVanish ?? charHidden.vanish) ||
      (directWebHidden ?? charHidden.webHidden)
    ) {
      return {
        dropped: [],
        hidden: true,
        marks: {},
        ...(nameValPrefixWarning ? { nameValPrefixWarning } : {}),
      };
    }

    return finalizeRunStyle(
      resolved,
      inHyperlink,
      containerBackgroundHex,
      nameValPrefixWarning
    );
  };

  return Object.freeze({
    hasTableStyleShading,
    isPresentationTableStyle,
    mayParagraphDraw,
    resolveParagraph,
    resolveRun,
  });
};
