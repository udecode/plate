import { relativeLuminance } from '../../internal/colors';
import type {
  DocxBlockProps,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import { DocxPackageError } from '../../internal/docxPackage';
import { parseOptionalXml } from '../../internal/packageParts';
import {
  normalizeWatermarkConfig,
  type PageWatermarkConfig,
} from '../../internal/pageLayout';
import type {
  DocxComment,
  DocxCommentReaction,
  DocxImportLimits,
} from '../../internal/types';
import {
  type PartialParagraphFormat,
  type PartialRunFormat,
  readParagraphPr,
  readRunPr,
  readWordShading,
  toggleState,
} from '../../internal/wordProperties';
import {
  isWordElement,
  wordAttr,
  wordChild,
  wordValue,
  xmlChildElements,
  type XmlDocument,
  type XmlElement,
  xmlElements,
  xmlGetAttribute,
  XMLNS_NAMESPACE,
} from '../../internal/xmlTree';

export type CommentMetadata = Omit<DocxComment, 'body' | 'target'>;

export type WordDroppedFeature =
  | 'alignment'
  | 'background-color'
  | 'bold'
  | 'border-style'
  | 'caps'
  | 'character-spacing'
  | 'code'
  | 'double-strike'
  | 'font-family'
  | 'font-size'
  | 'highlight'
  | 'indent'
  | 'italic'
  | 'kbd'
  | 'line-height'
  | 'paragraph-spacing'
  | 'row-height'
  | 'small-caps'
  | 'strikethrough'
  | 'subscript'
  | 'superscript'
  | 'text-color'
  | 'text-direction'
  | 'underline';

type WordStyleSemantic =
  | { kind: 'blockquote' }
  | { kind: 'code' }
  | { kind: 'code-kbd' }
  | { kind: 'codeBlock' }
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { kind: 'hyperlink' }
  | { kind: 'kbd' }
  | { kind: 'normal' }
  | { kind: 'presentation-look' };

type RawStyle = Readonly<{
  basedOn?: string;
  id: string;
  isDefault: boolean;
  name?: string;
  nameHasValPrefixNamespace: boolean;
  pPr?: XmlElement;
  rPr?: XmlElement;
  semantic?: WordStyleSemantic;
  styleElement: XmlElement;
  type: 'character' | 'numbering' | 'paragraph' | 'table';
}>;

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

type ResolvedRunStyle = Readonly<{
  dropped: readonly WordDroppedFeature[];
  hidden: boolean;
  marks: DocxRunMarks;
  nameValPrefixWarning?: boolean;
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

const PRE_RULES: ReadonlyArray<
  readonly [RegExp, RegExp, WordStyleSemantic, boolean?]
> = [
  [/^Plate Look(?: \d+)?$/i, /^PlateLook\d*$/i, { kind: 'presentation-look' }],
  [
    /^HTML Code Keyboard(?: \d+)?$/i,
    /^HTMLCodeKeyboard\d*$/i,
    { kind: 'code-kbd' },
    true,
  ],
  [/^HTML Code(?: \d+)?$/i, /^HTMLCode\d*$/i, { kind: 'code' }, true],
  [/^HTML Keyboard(?: \d+)?$/i, /^HTMLKeyboard\d*$/i, { kind: 'kbd' }, true],
  [/^Hyperlink(?: \d+)?$/i, /^Hyperlink(?: \d+)?$/i, { kind: 'hyperlink' }],
];
const POST_RULES: ReadonlyArray<readonly [RegExp, RegExp, WordStyleSemantic]> =
  [
    [
      /^(?:block text|intense quote|quote)$/i,
      /^(?:BlockText|IntenseQuote|Quote)$/,
      { kind: 'blockquote' },
    ],
    [/^html preformatted$/i, /^HTMLPreformatted$/, { kind: 'codeBlock' }],
  ];
const NORMAL_NAMES = new Set([
  'default paragraph font',
  'footnote reference',
  'footnote text',
  'normal',
  'normal (web)',
]);
const NORMAL_IDS = new Set([
  'DefaultParagraphFont',
  'FootnoteReference',
  'FootnoteText',
  'Normal',
]);
const TOGGLE_RUN_KEYS = [
  'bold',
  'caps',
  'doubleStrike',
  'italic',
  'smallCaps',
  'strikethrough',
] as const;
const BOOL_MARKS = ['bold', 'italic', 'strikethrough', 'code', 'kbd'] as const;
const DROPPED_FLAGS: ReadonlyArray<
  readonly [keyof PartialRunFormat, WordDroppedFeature]
> = [
  ['doubleStrike', 'double-strike'],
  ['caps', 'caps'],
  ['smallCaps', 'small-caps'],
  ['fontSize', 'font-size'],
  ['fontFamily', 'font-family'],
  ['characterSpacing', 'character-spacing'],
];

const classifyStyle = (
  id: string,
  name: string | undefined,
  pPr: XmlElement | undefined,
  hasValPrefix: boolean,
  type: RawStyle['type'] = 'paragraph'
): WordStyleSemantic | undefined => {
  const norm = name?.trim();
  const match = (nRe: RegExp, iRe: RegExp) =>
    norm ? nRe.test(norm) : iRe.test(id);
  if (type === 'table') {
    return match(/^Plate Look Table(?: \d+)?$/i, /^PlateLookTable\d*$/i)
      ? { kind: 'presentation-look' }
      : undefined;
  }
  for (const [nRe, iRe, sem, noVal] of PRE_RULES) {
    if (noVal && hasValPrefix) continue;
    if (match(nRe, iRe)) return sem;
  }
  const hm = norm
    ? /^heading\s*([1-6])$/i.exec(norm)
    : /^Heading([1-6])$/i.exec(id);
  if (hm) {
    return { kind: 'heading', level: Number(hm[1]) as 1 | 2 | 3 | 4 | 5 | 6 };
  }
  const outline = wordValue(pPr, 'outlineLvl');
  if (outline !== undefined) {
    const lvl = Number(outline) + 1;
    if (Number.isInteger(lvl) && lvl >= 1 && lvl <= 6) {
      return { kind: 'heading', level: lvl as 1 | 2 | 3 | 4 | 5 | 6 };
    }
  }
  for (const [nRe, iRe, sem] of POST_RULES) if (match(nRe, iRe)) return sem;
  if ((norm && NORMAL_NAMES.has(norm.toLowerCase())) || NORMAL_IDS.has(id)) {
    return { kind: 'normal' };
  }
  return undefined;
};

const drawsParagraphProperties = (pPr: XmlElement | undefined): boolean =>
  Boolean(
    pPr &&
    (wordChild(pPr, 'numPr') || wordChild(pPr, 'pBdr') || wordChild(pPr, 'shd'))
  );

const mergeRunFormat = (
  base: PartialRunFormat,
  override: PartialRunFormat,
  xor: boolean
): PartialRunFormat => {
  const next = { ...base, ...override };
  if (xor) {
    for (const k of TOGGLE_RUN_KEYS) {
      if (base[k] && override[k]) next[k] = false;
    }
  }
  return next;
};

const isReadable = (hex: string, bgHex?: string) => {
  const fg = relativeLuminance(hex);
  const bg = bgHex ? relativeLuminance(bgHex) : 1;
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 1.5;
};

export const createWordStyleIndex = (
  stylesDoc: XmlDocument | undefined
): WordStyleIndex => {
  const stylesById = new Map<string, RawStyle>();
  let defaultP: string | undefined;
  let defaultC: string | undefined;
  let defaultT: string | undefined;
  let docDefPPr: XmlElement | undefined;
  let docDefRPr: XmlElement | undefined;

  if (stylesDoc) {
    const docDefaults = wordChild(stylesDoc.root, 'docDefaults');
    docDefPPr = wordChild(wordChild(docDefaults, 'pPrDefault'), 'pPr');
    docDefRPr = wordChild(wordChild(docDefaults, 'rPrDefault'), 'rPr');
    for (const el of xmlChildElements(stylesDoc.root)) {
      if (!isWordElement(el, 'style')) continue;
      const id = wordAttr(el, 'styleId');
      if (!id) continue;
      const rawType = wordAttr(el, 'type') ?? 'paragraph';
      const type =
        rawType === 'character' ||
        rawType === 'numbering' ||
        rawType === 'table'
          ? rawType
          : 'paragraph';
      const nameEl = wordChild(el, 'name');
      const name = wordAttr(nameEl, 'val');
      const hasValPrefix = Boolean(
        nameEl?.attributes.some(
          (a) => a.uri === XMLNS_NAMESPACE && a.local === 'val'
        )
      );
      const basedOn = wordValue(el, 'basedOn');
      const pPr = wordChild(el, 'pPr');
      const rPr = wordChild(el, 'rPr');
      const isDefault =
        wordAttr(el, 'default') === '1' ||
        wordAttr(el, 'default')?.toLowerCase() === 'true';
      if (isDefault) {
        if (type === 'paragraph') defaultP = id;
        else if (type === 'character') defaultC = id;
        else if (type === 'table') defaultT = id;
      }
      stylesById.set(id, {
        ...(basedOn ? { basedOn } : {}),
        id,
        isDefault,
        ...(name ? { name } : {}),
        nameHasValPrefixNamespace: hasValPrefix,
        ...(pPr ? { pPr } : {}),
        ...(rPr ? { rPr } : {}),
        semantic: classifyStyle(id, name, pPr, hasValPrefix, type),
        styleElement: el,
        type,
      });
    }
  }

  const collectChain = (startId: string | undefined): RawStyle[] => {
    const chain: RawStyle[] = [];
    const seen = new Set<string>();
    let cur = startId;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const s = stylesById.get(cur);
      if (!s) break;
      chain.push(s);
      cur = s.basedOn;
    }
    return chain.reverse();
  };

  const tblShadeCache = new Map<string, boolean>();
  const pDrawCache = new Map<string, boolean>();
  const docDefDraws = drawsParagraphProperties(docDefPPr);
  const docDefVanish = Boolean(toggleState(wordChild(docDefRPr, 'vanish')));
  const docDefWebHidden = Boolean(
    toggleState(wordChild(docDefRPr, 'webHidden'))
  );

  const chainHidden = (
    chain: readonly RawStyle[],
    base: Readonly<{ vanish: boolean; webHidden: boolean }>
  ) => {
    let { vanish, webHidden } = base;
    for (const s of chain) {
      if (!s.rPr) continue;
      const v = toggleState(wordChild(s.rPr, 'vanish'));
      const w = toggleState(wordChild(s.rPr, 'webHidden'));
      if (v !== undefined) vanish = v;
      if (w !== undefined) webHidden = w;
    }
    return { vanish, webHidden };
  };

  return Object.freeze({
    hasTableStyleShading: (styleId) => {
      const id =
        styleId ??
        (defaultT && defaultT !== 'TableNormal' ? defaultT : undefined);
      if (!id) return false;
      let res = tblShadeCache.get(id);
      if (res === undefined) {
        res = collectChain(id).some(
          (s) =>
            s.semantic?.kind !== 'presentation-look' &&
            xmlElements(s.styleElement).some(
              (e) =>
                isWordElement(e, 'shd') && readWordShading(e).kind !== 'unset'
            )
        );
        tblShadeCache.set(id, res);
      }
      return res;
    },
    isPresentationTableStyle: (styleId) =>
      styleId !== undefined &&
      stylesById.get(styleId)?.semantic?.kind === 'presentation-look',
    mayParagraphDraw: (styleId) => {
      if (docDefDraws) return true;
      const id = styleId ?? defaultP;
      if (!id) return false;
      let res = pDrawCache.get(id);
      if (res === undefined) {
        res =
          !stylesById.has(id) ||
          collectChain(id).some((s) => drawsParagraphProperties(s.pPr));
        pDrawCache.set(id, res);
      }
      return res;
    },
    resolveParagraph: (pPr, isListItem): ResolvedParagraphStyle => {
      const styleId = wordValue(pPr, 'pStyle');
      const chain = collectChain(styleId);
      const paraHidden = chainHidden(
        styleId !== undefined ? chain : collectChain(defaultP),
        {
          vanish: docDefVanish,
          webHidden: docDefWebHidden,
        }
      );
      let headingLevel: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
      let isBlockquote = false;
      let isCodeBlock = false;
      const applySem = (s: WordStyleSemantic | undefined) => {
        if (s?.kind === 'heading') headingLevel = s.level;
        else if (s?.kind === 'blockquote') isBlockquote = true;
        else if (s?.kind === 'codeBlock') isCodeBlock = true;
      };
      const mergedP: PartialParagraphFormat = {};
      let mergedRun: PartialRunFormat = {
        vanish: paraHidden.vanish,
        webHidden: paraHidden.webHidden,
      };

      for (const s of chain) {
        applySem(s.semantic);
        const isStruct = s.semantic !== undefined;
        if (s.pPr) {
          const part = readParagraphPr(s.pPr, isListItem);
          if (!isStruct) {
            const prevAttrs = mergedP.indentUnsupportedAttrs;
            Object.assign(mergedP, part);
            if (prevAttrs || part.indentUnsupportedAttrs) {
              mergedP.indentUnsupportedAttrs = {
                ...prevAttrs,
                ...part.indentUnsupportedAttrs,
              };
            }
          } else if (part.hasBackground) mergedP.hasBackground = true;
        }
        if (s.rPr && !isStruct) {
          mergedRun = mergeRunFormat(mergedRun, readRunPr(s.rPr), false);
        }
      }
      if (styleId && chain.length === 0) {
        applySem(classifyStyle(styleId, undefined, pPr, false));
      }
      if (headingLevel === undefined) {
        const outline = wordValue(pPr, 'outlineLvl');
        if (outline !== undefined) {
          const lvl = Number(outline) + 1;
          if (Number.isInteger(lvl) && lvl >= 1 && lvl <= 6) {
            headingLevel = lvl as 1 | 2 | 3 | 4 | 5 | 6;
          }
        }
      }

      const directP = readParagraphPr(pPr, isListItem);
      mergedRun.vanish = paraHidden.vanish;
      mergedRun.webHidden = paraHidden.webHidden;
      const hasUnsupIndent = Object.values({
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
        if (hasUnsupIndent) dropped.push('indent');
        if (finalP.lineHeightUnsupported) dropped.push('line-height');
      }

      return {
        ...(finalP.align && finalP.align !== 'unset'
          ? { align: finalP.align }
          : {}),
        dropped,
        ...(headingLevel === undefined ? {} : { headingLevel }),
        isBlockquote,
        isCodeBlock,
        ...(isCodeBlock
          ? {}
          : {
              ...(finalP.firstLineIndentPx !== undefined &&
              finalP.firstLineIndentPx !== 'unset'
                ? { firstLineIndentPx: finalP.firstLineIndentPx }
                : {}),
              ...(finalP.indentEndPx !== undefined &&
              finalP.indentEndPx !== 'unset'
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
            }),
        ...(styleId ? { paragraphStyleId: styleId } : {}),
        styleRunFormat: mergedRun,
      };
    },
    resolveRun: (
      rPr,
      paragraphStyle,
      inHyperlink,
      containerBgHex
    ): ResolvedRunStyle => {
      const rStyleId = wordValue(rPr, 'rStyle');
      const charChain = collectChain(rStyleId);
      const cHidden = chainHidden(
        rStyleId !== undefined ? charChain : collectChain(defaultC),
        {
          vanish: Boolean(paragraphStyle.styleRunFormat.vanish),
          webHidden: Boolean(paragraphStyle.styleRunFormat.webHidden),
        }
      );
      const dirV = toggleState(wordChild(rPr, 'vanish'));
      const dirW = toggleState(wordChild(rPr, 'webHidden'));
      let fmt: PartialRunFormat = { ...paragraphStyle.styleRunFormat };
      let nameValPrefixWarning = false;

      const applyCharSem = (s: WordStyleSemantic | undefined) => {
        if (s?.kind === 'code' || s?.kind === 'code-kbd') fmt.code = true;
        if (s?.kind === 'kbd' || s?.kind === 'code-kbd') fmt.kbd = true;
      };
      for (const s of charChain) {
        if (s.nameHasValPrefixNamespace) nameValPrefixWarning = true;
        if (
          s.semantic?.kind === 'code' ||
          s.semantic?.kind === 'kbd' ||
          s.semantic?.kind === 'code-kbd'
        ) {
          applyCharSem(s.semantic);
        } else if (s.semantic === undefined && s.rPr) {
          fmt = mergeRunFormat(fmt, readRunPr(s.rPr), false);
        } else if (s.rPr) {
          const v = toggleState(wordChild(s.rPr, 'vanish'));
          const w = toggleState(wordChild(s.rPr, 'webHidden'));
          if (v !== undefined || w !== undefined) fmt.hidden = Boolean(v || w);
        }
      }
      if (rStyleId && charChain.length === 0) {
        applyCharSem(classifyStyle(rStyleId, undefined, undefined, false));
      }
      const resolved = mergeRunFormat(fmt, readRunPr(rPr), true);

      if ((dirV ?? cHidden.vanish) || (dirW ?? cHidden.webHidden)) {
        return {
          dropped: [],
          hidden: true,
          marks: {},
          ...(nameValPrefixWarning ? { nameValPrefixWarning } : {}),
        };
      }

      const dropped: WordDroppedFeature[] = [];
      const marks: { -readonly [K in keyof DocxRunMarks]: DocxRunMarks[K] } =
        {};
      for (const k of BOOL_MARKS) if (resolved[k]) marks[k] = true;
      if (resolved.underline && !inHyperlink) marks.underline = true;
      if (resolved.script) marks.script = resolved.script;

      let hasOwnBg = false;
      const hl = resolved.highlight;
      const shd = resolved.backgroundColor;
      if (hl?.kind === 'mark' || hl?.kind === 'value') {
        if (hl.kind === 'mark') marks.highlight = true;
        else marks.backgroundColor = `#${hl.hex}`;
        hasOwnBg = true;
        if (shd && shd.kind !== 'unset') dropped.push('background-color');
      } else {
        if (hl?.kind === 'unsupported') dropped.push('highlight');
        if (shd?.kind === 'value') {
          marks.backgroundColor = `#${shd.hex}`;
          hasOwnBg = true;
        } else if (shd?.kind === 'unsupported') {
          dropped.push('background-color');
        }
      }
      if (resolved.color?.kind === 'value') {
        if (hasOwnBg || isReadable(resolved.color.hex, containerBgHex)) {
          marks.color = `#${resolved.color.hex}`;
        } else dropped.push('text-color');
      } else if (resolved.color?.kind === 'unsupported') {
        dropped.push('text-color');
      }

      for (const [k, f] of DROPPED_FLAGS) if (resolved[k]) dropped.push(f);
      return {
        dropped,
        hidden: false,
        marks,
        ...(nameValPrefixWarning ? { nameValPrefixWarning } : {}),
      };
    },
  });
};

const VML_NS = 'urn:schemas-microsoft-com:vml';
const parseIsoDate = (raw: string | undefined) => {
  const ms = raw ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};

export const readWordWatermark = (
  doc: XmlDocument | undefined
): PageWatermarkConfig | undefined => {
  if (!doc) return undefined;
  const shape = xmlElements(doc).find(
    (el) =>
      el.uri === VML_NS &&
      el.local === 'shape' &&
      (xmlGetAttribute(el, 'id') ?? '').startsWith('PowerPlusWaterMarkObject')
  );
  if (!shape) return undefined;
  const kids = xmlChildElements(shape);
  const text = xmlGetAttribute(
    kids.find((c) => c.uri === VML_NS && c.local === 'textpath'),
    'string'
  )?.trim();
  if (!text) return undefined;
  const fillColor = xmlGetAttribute(shape, 'fillcolor')?.trim();
  const rotM = /(?:^|;)\s*rotation\s*:\s*(-?[\d.]+)/u.exec(
    xmlGetAttribute(shape, 'style') ?? ''
  );
  const rot = rotM?.[1] ? Number.parseFloat(rotM[1]) : 0;
  const angleDeg = Number.isFinite(rot)
    ? ((((rot + 180) % 360) + 360) % 360) - 180
    : 0;
  const rawOp = xmlGetAttribute(
    kids.find((c) => c.uri === VML_NS && c.local === 'fill'),
    'opacity'
  )?.trim();
  const opVal = rawOp
    ? rawOp.endsWith('f')
      ? Number.parseFloat(rawOp.slice(0, -1)) / 65_536
      : Number.parseFloat(rawOp)
    : Number.NaN;
  return normalizeWatermarkConfig({
    angleDeg,
    ...(fillColor && /^#[\da-f]{6}$/iu.test(fillColor)
      ? { color: fillColor.toLowerCase() }
      : {}),
    enabled: true,
    layout: angleDeg === 0 ? 'banner' : 'diagonal',
    ...(Number.isFinite(opVal) ? { opacity: opVal } : {}),
    text,
  });
};

const optByLocal = (
  entries: ReadonlyMap<string, Uint8Array>,
  part: string | undefined,
  local: string
) => {
  const doc = parseOptionalXml(entries, part);
  return doc ? xmlElements(doc).filter((e) => e.local === local) : [];
};

export const readCommentRecords = (
  entries: ReadonlyMap<string, Uint8Array>,
  commentsPart: string | undefined,
  commentsExtendedPart: string | undefined,
  commentsIdsPart: string | undefined,
  commentsExtensiblePart: string | undefined,
  peoplePart: string | undefined,
  limits: DocxImportLimits
): Readonly<{
  elementsById: ReadonlyMap<string, XmlElement>;
  metadataById: ReadonlyMap<string, CommentMetadata>;
}> => {
  const metadataById = new Map<string, CommentMetadata>();
  const elementsById = new Map<string, XmlElement>();
  const commentsDoc = commentsPart
    ? parseOptionalXml(entries, commentsPart)
    : undefined;
  if (!commentsDoc) return { elementsById, metadataById };

  const records = xmlElements(commentsDoc).filter((e) =>
    isWordElement(e, 'comment')
  );
  if (records.length > limits.maxComments) {
    throw new DocxPackageError({
      actual: records.length,
      code: 'limit-exceeded',
      limit: 'maxComments',
      maximum: limits.maxComments,
      message: 'DOCX exceeds maxComments.',
      severity: 'error',
    });
  }

  const idByPara = new Map<string, string>();
  const paraIdsById = new Map<string, readonly string[]>();
  for (const r of records) {
    const id = wordAttr(r, 'id');
    const pids: string[] = [];
    for (const e of xmlElements(r)) {
      if (!isWordElement(e, 'p')) continue;
      const pid = xmlGetAttribute(e, 'paraId');
      if (pid) {
        pids.push(pid);
        if (id) idByPara.set(pid, id);
      }
    }
    if (id) {
      elementsById.set(id, r);
      paraIdsById.set(id, pids);
    }
  }

  const extByPara = new Map<
    string,
    Readonly<{ done: boolean | null; parent: string | null }>
  >();
  for (const item of optByLocal(entries, commentsExtendedPart, 'commentEx')) {
    const pid = xmlGetAttribute(item, 'paraId');
    if (!pid) continue;
    const done = xmlGetAttribute(item, 'done');
    extByPara.set(pid, {
      done: done === undefined ? null : done === '1' || done === 'true',
      parent: xmlGetAttribute(item, 'paraIdParent') ?? null,
    });
  }

  const durableByPara = new Map<string, string>();
  for (const item of optByLocal(entries, commentsIdsPart, 'commentId')) {
    const pid = xmlGetAttribute(item, 'paraId');
    const did = xmlGetAttribute(item, 'durableId');
    if (pid && did) durableByPara.set(pid, did);
  }

  const dateUtcByDur = new Map<string, string>();
  const reactionsByDur = new Map<string, readonly DocxCommentReaction[]>();
  for (const item of optByLocal(
    entries,
    commentsExtensiblePart,
    'commentExtensible'
  )) {
    const did = xmlGetAttribute(item, 'durableId')?.toUpperCase();
    if (!did) continue;
    const du = xmlGetAttribute(item, 'dateUtc');
    if (du) dateUtcByDur.set(did, du);
    const rx: DocxCommentReaction[] = [];
    for (const d of xmlElements(item)) {
      if (d.local !== 'reaction') continue;
      const emoji = xmlGetAttribute(d, 'emoji')?.trim();
      if (!emoji) continue;
      const authorName = xmlGetAttribute(d, 'author')?.trim();
      const authorInit = xmlGetAttribute(d, 'initials')?.trim();
      const createdAt = parseIsoDate(xmlGetAttribute(d, 'dateUtc')?.trim());
      const userId = xmlGetAttribute(d, 'userId')?.trim();
      rx.push(
        Object.freeze({
          ...(authorName
            ? {
                author: Object.freeze({
                  ...(authorInit ? { initials: authorInit } : {}),
                  name: authorName,
                }),
              }
            : {}),
          ...(createdAt ? { createdAt } : {}),
          emoji,
          ...(userId ? { userId } : {}),
        })
      );
    }
    if (rx.length > 0) reactionsByDur.set(did, Object.freeze(rx));
  }

  const peopleByUid = new Map<string, string>();
  for (const p of optByLocal(entries, peoplePart, 'person')) {
    const name = xmlGetAttribute(p, 'author');
    if (!name) continue;
    for (const c of xmlChildElements(p)) {
      const uid =
        c.local === 'presenceInfo' ? xmlGetAttribute(c, 'userId') : undefined;
      if (uid) peopleByUid.set(uid, name);
    }
  }

  for (const r of records) {
    const id = wordAttr(r, 'id');
    if (!id) continue;
    const revPids = [...(paraIdsById.get(id) ?? [])].reverse();
    const ext = revPids
      .map((p) => extByPara.get(p))
      .find((x) => x !== undefined);
    const durableId =
      revPids.map((p) => durableByPara.get(p)).find((x) => x !== undefined) ??
      null;
    const rawAuthor = wordAttr(r, 'author');
    const author = rawAuthor
      ? (peopleByUid.get(rawAuthor) ?? rawAuthor)
      : undefined;
    const initials = wordAttr(r, 'initials');
    const durKey = durableId?.toUpperCase();
    const reactions = durKey ? reactionsByDur.get(durKey) : undefined;
    metadataById.set(id, {
      author: author
        ? { ...(initials ? { initials } : {}), name: author }
        : null,
      createdAt:
        parseIsoDate(durKey ? dateUtcByDur.get(durKey) : undefined) ??
        parseIsoDate(wordAttr(r, 'date')) ??
        null,
      durableId,
      id,
      parentId: ext?.parent ? (idByPara.get(ext.parent) ?? null) : null,
      ...(reactions ? { reactions } : {}),
      resolved: ext?.done ?? null,
    });
  }
  return { elementsById, metadataById };
};

const INVISIBLE_STORY_MARKERS = new Set([
  'bookmarkEnd',
  'bookmarkStart',
  'commentRangeEnd',
  'commentRangeStart',
  'permEnd',
  'permStart',
  'proofErr',
]);
const NOTE_SEPARATORS = new Set(['continuationSeparator', 'separator']);

export const isEmptyXmlStory = (
  story: XmlElement,
  mayParagraphDraw: (styleId: string | undefined) => boolean
): boolean =>
  xmlChildElements(story).every((p) => {
    if (!isWordElement(p, 'p')) return false;
    const pPr = wordChild(p, 'pPr');
    if (
      drawsParagraphProperties(pPr) ||
      mayParagraphDraw(wordValue(pPr, 'pStyle'))
    ) {
      return false;
    }
    return xmlChildElements(p).every(
      (c) =>
        isWordElement(c) &&
        (c.local === 'pPr' ||
          INVISIBLE_STORY_MARKERS.has(c.local) ||
          (c.local === 'r' &&
            xmlChildElements(c).every(
              (rc) =>
                isWordElement(rc, 'rPr') ||
                (isWordElement(rc, 't') &&
                  rc.children.every((n) => n.kind === 'text' && n.value === ''))
            )))
    );
  });

export const xmlPartHoldsNotes = (
  partDoc: XmlDocument,
  mayParagraphDraw: (styleId: string | undefined) => boolean
): boolean =>
  xmlChildElements(partDoc.root).some((el) => {
    if (!isWordElement(el, 'footnote') && !isWordElement(el, 'endnote')) {
      return false;
    }
    const type = wordAttr(el, 'type');
    if (type && NOTE_SEPARATORS.has(type)) return false;
    return (
      type !== 'continuationNotice' || !isEmptyXmlStory(el, mayParagraphDraw)
    );
  });

export const findXmlNoteElements = (
  partDoc: XmlDocument,
  kind: 'endnote' | 'footnote'
): ReadonlyArray<Readonly<{ element: XmlElement; id: string }>> => {
  const notes: Array<Readonly<{ element: XmlElement; id: string }>> = [];
  for (const el of xmlChildElements(partDoc.root)) {
    if (!isWordElement(el, kind)) continue;
    const type = wordAttr(el, 'type');
    if (type && (NOTE_SEPARATORS.has(type) || type === 'continuationNotice')) {
      continue;
    }
    const id = wordAttr(el, 'id');
    if (id !== undefined) notes.push({ element: el, id });
  }
  return notes;
};
