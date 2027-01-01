import { parseCssColorToHex } from '../../internal/colors';
import type {
  DocxBlock as CompiledBlock,
  DocxCommentEntry as CompiledComment,
  DocxDoc as CompiledDocxDocument,
  DocxFootnote as CompiledFootnote,
  DocxInline as CompiledInline,
  DocxReviewRun as ReviewRun,
  DocxRevision,
} from '../../internal/docxCodec';
import {
  MIN_NARROWED_WIDTH,
  type PageWatermarkConfig,
  type ResolvedDocxSection,
  writeSectionProperties,
} from '../../internal/pageLayout';
import type { DocxComment } from '../../internal/types';
import { LIKE } from '../../internal/wordStyles';
import {
  el,
  escapeXml,
  escapeXmlAttr,
  NS,
  raw,
  type XmlChild,
  xmlDocument,
  type XmlRaw,
} from '../../internal/xmlTree';
import type {
  BuildOoxmlOptions,
  FontEntry,
  OoxmlBuildContext,
  ScopeContext,
} from './ooxmlBuilder';
import { buildBlocksXml, buildParagraphXml } from './ooxmlStory.internal';

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const WATERMARK_SHAPETYPE =
  '<v:shapetype id="_x0000_t136" coordsize="21600,21600" o:spt="136" adj="10800" path="m@7,l@8,m@5,21600l@6,21600e">' +
  '<v:formulas><v:f eqn="sum #0 0 10800"/><v:f eqn="prod #0 2 1"/><v:f eqn="sum 21600 0 @1"/><v:f eqn="sum 0 0 @2"/>' +
  '<v:f eqn="sum 21600 0 @3"/><v:f eqn="if @0 @3 0"/><v:f eqn="if @0 21600 @1"/><v:f eqn="if @0 0 @2"/>' +
  '<v:f eqn="if @0 @4 21600"/><v:f eqn="mid @5 @6"/><v:f eqn="mid @8 @5"/><v:f eqn="mid @7 @8"/>' +
  '<v:f eqn="mid @6 @7"/><v:f eqn="sum @6 0 @5"/></v:formulas>' +
  '<v:path textpathok="t" o:connecttype="custom" o:connectlocs="@9,0;@10,10800;@11,21600;@12,10800" o:connectangles="270,180,90,0"/>' +
  '<v:textpath on="t" fitshape="t"/><v:handles><v:h position="#0,bottomRight" xrange="6629,14971"/></v:handles>' +
  '<o:lock v:ext="edit" text="t" shapetype="t"/></v:shapetype>';

const buildWatermarkParagraphXml = (
  wm: PageWatermarkConfig,
  idx: number
): XmlRaw => {
  const text = wm.text.trim();
  const fill = parseCssColorToHex(wm.color) ?? 'C0C0C0';
  const op =
    Math.round(
      (typeof wm.opacity === 'number' && Number.isFinite(wm.opacity)
        ? Math.min(1, Math.max(0.05, wm.opacity))
        : 0.5) * 1000
    ) / 1000;
  const rot =
    wm.layout === 'banner' ||
    typeof wm.angleDeg !== 'number' ||
    !Number.isFinite(wm.angleDeg)
      ? 0
      : ((Math.round(wm.angleDeg) % 360) + 360) % 360;
  const hPt = Math.round(
    Math.min(180, Math.max(48, (468 / Math.max(1, text.length)) * 1.8))
  );
  return raw(
    `<w:p><w:pPr><w:spacing w:after="0" w:before="0"/></w:pPr><w:r><w:rPr><w:noProof/></w:rPr><w:pict>${WATERMARK_SHAPETYPE}` +
      `<v:shape fillcolor="#${fill}" id="PowerPlusWaterMarkObject${idx}" o:allowincell="f" o:spid="_x0000_s${2048 + idx}" stroked="f" ` +
      `style="position:absolute;margin-left:0;margin-top:0;width:468pt;height:${hPt}pt;rotation:${rot};z-index:-251657216;mso-position-horizontal:center;mso-position-horizontal-relative:margin;mso-position-vertical:center;mso-position-vertical-relative:margin" type="#_x0000_t136">` +
      `<v:fill opacity="${op}"/><v:textpath string="${escapeXmlAttr(text)}" style="font-family:&quot;Calibri&quot;;font-size:1pt"/>` +
      '<w10:wrap anchorx="margin" anchory="margin"/></v:shape></w:pict></w:r></w:p>'
  );
};

export const collectReviewInfoFromBlocks = (
  blocks: readonly CompiledBlock[],
  authors: Set<string>,
  state: { maxRevisionId: number }
): void => {
  const addRev = (rev: DocxRevision | null | undefined) => {
    if (!rev) return;
    if (rev.author) authors.add(rev.author);
    if (rev.id > state.maxRevisionId) state.maxRevisionId = rev.id;
  };
  const addRun = (run: ReviewRun | undefined) => {
    if (!run) return;
    addRev(run.deletion);
    addRev(run.format);
    for (const ins of run.insertionsOuterFirst) addRev(ins);
  };
  const walkInlines = (inlines: readonly CompiledInline[]) => {
    for (const i of inlines) {
      if (i.kind === 'link') walkInlines(i.children);
      else if ('reviewRun' in i) addRun(i.reviewRun);
    }
  };
  for (const b of blocks) {
    if ('reviewRun' in b) addRun(b.reviewRun);
    if ('structureRevision' in b) addRev(b.structureRevision);
    if (b.kind === 'paragraph') {
      addRev(b.paragraphBreakRevision?.revision);
      walkInlines(b.children);
    } else if (b.kind === 'blockquote' || b.kind === 'toc') {
      collectReviewInfoFromBlocks(b.children, authors, state);
    } else if (b.kind === 'table') {
      addRev(b.gridRevision?.revision);
      addRev(b.propertyRevision?.revision);
      for (const r of b.rows) {
        addRev(r.rowRevision?.revision);
        addRev(r.propertyRevision?.revision);
        for (const c of r.cells) {
          addRev(c.cellRevision?.revision);
          addRev(c.propertyRevision?.revision);
          collectReviewInfoFromBlocks(c.children, authors, state);
        }
      }
    } else if (b.kind === 'blockImage' && b.caption) walkInlines(b.caption);
  }
};

const injectSectPrIntoParagraph = (
  pXml: XmlRaw,
  sectPr: XmlRaw
): XmlRaw | null => {
  const s = pXml.xml;
  if (
    (!s.startsWith('<w:p>') && !s.startsWith('<w:p ')) ||
    !s.endsWith('</w:p>')
  ) {
    return null;
  }
  const openEnd = s.indexOf('>');
  if (openEnd === -1) return null;
  const after = s.slice(openEnd + 1);
  if (!after.startsWith('<w:pPr>') && !after.startsWith('<w:pPr ')) {
    return raw(
      `${s.slice(0, openEnd + 1)}<w:pPr>${sectPr.xml}</w:pPr>${after}`
    );
  }
  let depth = 0;
  for (let cur = openEnd + 1; cur < s.length;) {
    const o = s.indexOf('<w:pPr', cur);
    const c = s.indexOf('</w:pPr>', cur);
    if (c === -1) return null;
    if (o !== -1 && o < c) {
      if (s[o + 6] === '>' || s[o + 6] === ' ') {
        const se = s.indexOf('>', o);
        if (se !== -1 && s[se - 1] !== '/') depth += 1;
      }
      cur = o + 6;
    } else {
      depth -= 1;
      if (depth === 0) {
        const body = s.slice(openEnd + 1, c);
        if (body.includes('<w:sectPr')) return null;
        const chIdx = body.indexOf('<w:pPrChange');
        const at = chIdx !== -1 ? openEnd + 1 + chIdx : c;
        return raw(`${s.slice(0, at)}${sectPr.xml}${s.slice(at)}`);
      }
      cur = c + 8;
    }
  }
  return null;
};

const HDR_FTR_NS =
  `xmlns:a="${NS.a}" xmlns:m="${NS.m}" xmlns:o="${NS.o}" xmlns:pic="${NS.pic}" xmlns:r="${NS.r}" ` +
  `xmlns:v="${NS.v}" xmlns:ve="${NS.ve}" xmlns:w="${NS.w}" xmlns:w10="${NS.w10}" xmlns:wp="${NS.wp}"`;
const DOC_NS =
  `xmlns:a="${NS.a}" xmlns:cdr="${NS.cdr}" xmlns:m="${NS.m}" xmlns:o="${NS.o}" xmlns:pic="${NS.pic}" ` +
  `xmlns:r="${NS.r}" xmlns:v="${NS.v}" xmlns:ve="${NS.ve}" xmlns:vt="${NS.vt}" xmlns:w="${NS.w}" ` +
  `xmlns:w10="${NS.w10}" xmlns:wne="${NS.wne}" xmlns:wp="${NS.wp}"`;

export const buildDocumentAndSections = (
  ctx: OoxmlBuildContext,
  compiled: CompiledDocxDocument,
  options: BuildOoxmlOptions
) => {
  const bodyIndices: Array<number | null> = [];
  const bodyBlocksXml = buildBlocksXml(
    ctx,
    compiled.blocks,
    {
      inQuote: false,
      maximumWidth: ctx.availableDocumentSpace,
      relTarget: 'document',
    },
    (b, n) => {
      for (let i = 0; i < n; i += 1) bodyIndices.push(b.mainBlockIndex ?? null);
    }
  );
  const bodyContent = bodyBlocksXml.length > 0 ? bodyBlocksXml : [el('w:p')];
  if (bodyBlocksXml.length === 0) bodyIndices.push(null);

  const headerFooterParts = new Map<string, string>();
  const storyPartRel = new Map<string, string>();
  let nextH = 1;
  let nextF = options.pageNumber ? 2 : 1;
  const activeWm =
    options.watermark?.enabled && options.watermark.text.trim()
      ? options.watermark
      : undefined;
  let wmCount = 0;

  const registerHF = (
    kind: 'footer' | 'header',
    file: string,
    blocks: readonly CompiledBlock[],
    width: number
  ) => {
    const xmls = buildBlocksXml(ctx, blocks, {
      inQuote: false,
      maximumWidth: width,
      relTarget: file,
    });
    if (kind === 'header' && activeWm) {
      wmCount += 1;
      xmls.unshift(buildWatermarkParagraphXml(activeWm, wmCount));
    }
    const tag = kind === 'header' ? 'w:hdr' : 'w:ftr';
    headerFooterParts.set(
      `word/${file}`,
      `${XML_DECL}<${tag} ${HDR_FTR_NS}>${xmls.length ? xmls.map((x) => x.xml).join('') : '<w:p/>'}</${tag}>`
    );
    return ctx.registerPageStory(kind, file);
  };

  const ensureStoryRel = (
    kind: 'footer' | 'header',
    rootKey: string,
    width: number
  ) => {
    const blocks = compiled.storyBlocks?.get(rootKey);
    if (!blocks) return undefined;
    const key = `${kind}:${rootKey}`;
    let relId = storyPartRel.get(key);
    if (!relId) {
      const file =
        kind === 'header' ? `header${nextH}.xml` : `footer${nextF}.xml`;
      if (kind === 'header') nextH += 1;
      else nextF += 1;
      relId = registerHF(kind, file, blocks, width);
      storyPartRel.set(key, relId);
    }
    return relId;
  };
  let wmRelId: string | undefined;
  const ensureWm = (w: number) =>
    activeWm
      ? (wmRelId ??= registerHF('header', 'headerWatermark.xml', [], w))
      : undefined;

  const buildSectPr = (sec: ResolvedDocxSection): XmlRaw => {
    const w = Math.max(
      MIN_NARROWED_WIDTH,
      sec.pageWidth - sec.margins.left - sec.margins.right
    );
    const hRefs: XmlChild[] = [];
    const fRefs: XmlChild[] = [];
    for (const slot of ['default', 'first', 'even'] as const) {
      const shown =
        slot === 'default' ||
        (slot === 'first' && sec.differentFirstPage) ||
        (slot === 'even' && ctx.hasEvenHeaderOrFooter);
      const hr = sec.headerRoots?.[slot]
        ? ensureStoryRel('header', sec.headerRoots[slot], w)
        : shown
          ? ensureWm(w)
          : undefined;
      if (hr) {
        hRefs.push(el('w:headerReference', { 'r:id': hr, 'w:type': slot }));
      }
      const fr = sec.footerRoots?.[slot]
        ? ensureStoryRel('footer', sec.footerRoots[slot], w)
        : undefined;
      if (fr) {
        fRefs.push(el('w:footerReference', { 'r:id': fr, 'w:type': slot }));
      }
    }
    const genF = !sec.footerRoots?.default
      ? ctx.ensureGeneratedFooterRelId()
      : undefined;
    if (genF) {
      fRefs.push(
        el('w:footerReference', { 'r:id': genF, 'w:type': 'default' })
      );
    }
    return el('w:sectPr', undefined, [
      ...hRefs,
      ...fRefs,
      ...writeSectionProperties(sec, options.lineNumbers),
    ]);
  };

  let finalBody: XmlRaw[] = bodyContent;
  let sectPr: XmlRaw;
  const lastSec = ctx.resolvedSections?.at(-1);

  if (ctx.resolvedSections && lastSec) {
    sectPr = buildSectPr(lastSec);
    const nonFinal = ctx.resolvedSections.slice(0, -1);
    if (nonFinal.length > 0) {
      finalBody = [...bodyContent];
      const nextIdx = [...bodyIndices];
      let inserted = 0;
      for (const sec of nonFinal) {
        const target = sec.afterBlockIndex ?? 0;
        let lastIdx = -1;
        for (let i = 0; i < nextIdx.length; i += 1) {
          const curIdx = nextIdx[i];
          if (curIdx !== null && curIdx <= target) lastIdx = i;
        }
        const sp = buildSectPr(sec);
        const patched =
          lastIdx >= 0
            ? injectSectPrIntoParagraph(finalBody[lastIdx], sp)
            : null;
        if (patched) finalBody[lastIdx] = patched;
        else {
          let pos = lastIdx >= 0 ? lastIdx + 1 : inserted;
          if (lastIdx >= 0) {
            while (pos < nextIdx.length && nextIdx[pos] === null) pos += 1;
          }
          finalBody.splice(pos, 0, raw(`<w:p><w:pPr>${sp.xml}</w:pPr></w:p>`));
          nextIdx.splice(pos, 0, null);
          inserted += 1;
        }
      }
      bodyIndices.length = 0;
      bodyIndices.push(...nextIdx);
    }
  } else {
    const wm = ensureWm(ctx.pageWidth - ctx.margins.left - ctx.margins.right);
    const gf = ctx.ensureGeneratedFooterRelId();
    sectPr = el('w:sectPr', undefined, [
      wm ? el('w:headerReference', { 'r:id': wm, 'w:type': 'default' }) : null,
      gf ? el('w:footerReference', { 'r:id': gf, 'w:type': 'default' }) : null,
      ...writeSectionProperties(ctx, options.lineNumbers),
    ]);
  }

  return {
    bodyChildMainBlockIndices: bodyIndices,
    documentXml: `${XML_DECL}<w:document ${DOC_NS}><w:body>${finalBody.map((b) => b.xml).join('')}${sectPr.xml}</w:body></w:document>`,
    headerFooterParts,
  };
};

const toIsoUtc = (d: string | null | undefined) => {
  const ms = d ? Date.parse(d) : Number.NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};

const stampLastParaId = (
  blocks: readonly XmlRaw[],
  paraId: string
): XmlRaw[] => {
  const res = [...blocks];
  const last = res.at(-1);
  if (last && /^<w:p[ >/]/.test(last.xml)) {
    res[res.length - 1] = raw(
      `<w:p w14:paraId="${escapeXml(paraId)}" w14:textId="77777777"${last.xml.slice(4)}`
    );
    return res;
  }
  res.push(
    raw(`<w:p w14:paraId="${escapeXml(paraId)}" w14:textId="77777777"/>`)
  );
  return res;
};

const LIKE_EMOJI = '👍';
/** For a reaction that Word keeps without showing it. */
const OTHER_REACTION = '2';
/** Names the emojis of a user among extensions. Their markup is public, but Microsoft has not said what it calls them. */
const EMOJIS_URI = '{6B0C2B5E-3E0D-4C77-9F2A-5D1E6A94C0B7}';
/** The reactions to a comment as [MS-OREACTXML] has them. Each user has one entry, and Word itself knows only a Like. */
const buildReactionsXml = (
  reactions: NonNullable<DocxComment['reactions']>
): XmlRaw => {
  const byUser = Map.groupBy(reactions, ({ author, userId, userProvider }) =>
    JSON.stringify([userProvider || 'None', userId || author?.name])
  );
  const infos = [...byUser.values()].map((own) => {
    const [{ author, createdAt: at, userId, userProvider }] = own;
    const id = userId || author?.name || 'Unknown';
    const isLike = own.some(({ emoji }) => emoji === LIKE_EMOJI);
    const details = own.map(({ createdAt, emoji }) =>
      el('rd:reactionDetail', { dateUtc: toIsoUtc(createdAt), reaction: emoji })
    );
    const xml = el('cr:reactionInfo', { dateUtc: toIsoUtc(at) }, [
      el('cr:user', {
        userId: id,
        userName: author?.name || id,
        userProvider: userProvider || 'None',
      }),
      isLike && own.length === 1
        ? null
        : el('cr:extLst', undefined, [
            el('oel:ext', { uri: EMOJIS_URI, 'xmlns:oel': NS.oel }, [
              el('rd:reactionDetails', { 'xmlns:rd': NS.rd }, details),
            ]),
          ]),
    ]);
    return { isLike, xml };
  });
  const kinds = Map.groupBy(infos, ({ isLike }) =>
    isLike ? LIKE : OTHER_REACTION
  );
  return el('w16cex:extLst', undefined, [
    el(
      'w16:ext',
      {
        'w16:uri': '{CE6994B0-6A32-4C9F-8C6B-6E91EDA988CE}',
        'xmlns:w16': NS.w16,
      },
      [
        el(
          'cr:reactions',
          { 'xmlns:cr': NS.cr },
          [...kinds].map(([reactionType, all]) =>
            el(
              'cr:reaction',
              { reactionType },
              all.map(({ xml }) => xml)
            )
          )
        ),
      ]
    ),
  ]);
};

export const buildCommentsAndPeopleParts = (
  ctx: OoxmlBuildContext,
  compiled: CompiledDocxDocument
) => {
  let commentsXml: string | undefined;
  let commentsExtendedXml: string | undefined;
  let commentsIdsXml: string | undefined;
  let commentsExtensibleXml: string | undefined;
  let peopleXml: string | undefined;

  const authors = new Set<string>();
  const dummy = { maxRevisionId: 0 };
  collectReviewInfoFromBlocks(compiled.blocks, authors, dummy);
  for (const b of compiled.storyBlocks?.values() ?? []) {
    collectReviewInfoFromBlocks(b, authors, dummy);
  }
  for (const fn of compiled.footnotes) {
    collectReviewInfoFromBlocks(fn.blocks, authors, dummy);
  }
  for (const { comment } of compiled.comments) {
    if (comment.author?.name) authors.add(comment.author.name);
  }

  if (compiled.comments.length > 0) {
    const scope: ScopeContext = {
      inQuote: false,
      maximumWidth: ctx.availableDocumentSpace,
      paragraphStyle: 'CommentText',
      relTarget: 'comments',
    };
    const annRef = raw(
      '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>'
    );
    commentsXml = xmlDocument(
      el(
        'w:comments',
        {
          'xmlns:a': NS.a,
          'xmlns:m': NS.m,
          'xmlns:pic': NS.pic,
          'xmlns:r': NS.r,
          'xmlns:w': NS.w,
          'xmlns:w14': NS.w14,
          'xmlns:wp': NS.wp,
        },
        compiled.comments.map((item: CompiledComment) => {
          const [first, ...rest] = item.blocks;
          const rawBlocks =
            first?.kind === 'paragraph' && !first.listItem
              ? [
                  buildParagraphXml(ctx, first, scope, undefined, [annRef]),
                  ...buildBlocksXml(ctx, rest, scope),
                ]
              : buildBlocksXml(ctx, item.blocks, scope);
          return el(
            'w:comment',
            {
              ...(item.comment.author
                ? {
                    'w:author': item.comment.author.name,
                    ...(item.comment.author.initials
                      ? { 'w:initials': item.comment.author.initials }
                      : {}),
                  }
                : {}),
              ...(item.comment.createdAt
                ? { 'w:date': item.comment.createdAt }
                : {}),
              'w:id': item.id,
            },
            stampLastParaId(rawBlocks, item.paragraphId)
          );
        })
      )
    );
    ctx.registerDocPart('comments');

    const paraById = new Map(
      compiled.comments.map((i) => [i.comment.id, i.paragraphId])
    );
    commentsExtendedXml = xmlDocument(
      el(
        'w15:commentsEx',
        { 'xmlns:w15': NS.w15 },
        compiled.comments.map(({ comment, paragraphId }) => {
          const parent = comment.parentId
            ? paraById.get(comment.parentId)
            : undefined;
          return el('w15:commentEx', {
            ...(comment.resolved !== null
              ? { 'w15:done': comment.resolved ? '1' : '0' }
              : {}),
            'w15:paraId': paragraphId,
            ...(parent ? { 'w15:paraIdParent': parent } : {}),
          });
        })
      )
    );
    ctx.registerDocPart('commentsExtended');

    const usedDurable = new Set(
      compiled.comments
        .map(({ comment }) => comment.durableId?.toUpperCase())
        .filter((s): s is string => Boolean(s))
    );
    let seq = 0x10_00_00_01;
    const withDurable = compiled.comments.map((item) => {
      if (item.comment.durableId) {
        return { ...item, durableId: item.comment.durableId };
      }
      let cand = seq.toString(16).toUpperCase().padStart(8, '0');
      while (usedDurable.has(cand)) {
        seq += 1;
        cand = seq.toString(16).toUpperCase().padStart(8, '0');
      }
      usedDurable.add(cand);
      seq += 1;
      return { ...item, durableId: cand };
    });

    commentsIdsXml = `${XML_DECL}<w16cid:commentsIds xmlns:w16cid="${NS.w16cid}">${withDurable
      .map(
        ({ durableId, paragraphId }) =>
          `<w16cid:commentId w16cid:durableId="${escapeXmlAttr(durableId)}" w16cid:paraId="${escapeXmlAttr(paragraphId)}"/>`
      )
      .join('')}</w16cid:commentsIds>`;
    ctx.registerDocPart('commentsIds');

    commentsExtensibleXml = xmlDocument(
      el(
        'w16cex:commentsExtensible',
        { 'xmlns:w16cex': NS.w16cex },
        withDurable.map(({ comment, durableId }) => {
          const dateUtc = toIsoUtc(comment.createdAt);
          return el(
            'w16cex:commentExtensible',
            {
              ...(dateUtc ? { 'w16cex:dateUtc': dateUtc } : {}),
              'w16cex:durableId': durableId,
            },
            comment.reactions?.length
              ? [buildReactionsXml(comment.reactions)]
              : undefined
          );
        })
      )
    );
    ctx.registerDocPart('commentsExtensible');
  }

  if (authors.size > 0) {
    peopleXml = `${XML_DECL}<w15:people xmlns:w15="${NS.w15}">${[...authors]
      .map((a) => {
        const ea = escapeXmlAttr(a);
        return `<w15:person w15:author="${ea}"><w15:presenceInfo w15:providerId="None" w15:userId="${ea}"/></w15:person>`;
      })
      .join('')}</w15:people>`;
    ctx.registerDocPart('people');
  }
  return {
    commentsExtendedXml,
    commentsExtensibleXml,
    commentsIdsXml,
    commentsXml,
    peopleXml,
  };
};

export const buildFootnotesPart = (
  ctx: OoxmlBuildContext,
  compiled: CompiledDocxDocument
): string | undefined => {
  if (compiled.footnotes.length === 0) return undefined;
  const scope: ScopeContext = {
    inQuote: false,
    maximumWidth: ctx.availableDocumentSpace,
    paragraphStyle: 'FootnoteText',
    relTarget: 'footnotes',
  };
  const fnRef = raw(
    '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>'
  );
  const spaceRun = raw('<w:r><w:t xml:space="preserve"> </w:t></w:r>');
  ctx.registerDocPart('footnotes');
  const sep =
    '<w:footnote w:id="-1" w:type="separator"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote>' +
    '<w:footnote w:id="0" w:type="continuationSeparator"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>';
  const items = compiled.footnotes
    .map((item: CompiledFootnote) => {
      const [first, ...rest] = item.blocks;
      const blocks =
        first?.kind === 'paragraph' && !first.listItem
          ? [
              buildParagraphXml(
                ctx,
                first,
                scope,
                undefined,
                first.children.length > 0 ? [fnRef, spaceRun] : [fnRef]
              ),
              ...buildBlocksXml(ctx, rest, scope),
            ]
          : [
              raw(
                `<w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr>${fnRef.xml}</w:p>`
              ),
              ...buildBlocksXml(ctx, item.blocks, scope),
            ];
      return `<w:footnote w:id="${item.id + ctx.footnoteIdOffset}">${blocks.map((b) => b.xml).join('')}</w:footnote>`;
    })
    .join('');
  return `${XML_DECL}<w:footnotes xmlns:a="${NS.a}" xmlns:m="${NS.m}" xmlns:pic="${NS.pic}" xmlns:r="${NS.r}" xmlns:w="${NS.w}" xmlns:wp="${NS.wp}">${sep}${items}</w:footnotes>`;
};

const BUILTIN_FONTS_XML = [
  ['Arial', '020B0604020202020204', '00', 'auto'],
  ['Calibri', '020F0502020204030204', '00', 'swiss'],
  ['Calibri Light', '020F0302020204030204', '00', 'swiss'],
  ['Courier New', '02070309020205020404', '00', 'auto'],
  ['Symbol', '05050102010706020507', '02', 'decorative'],
  ['Times New Roman', '02020603050405020304', '00', 'roman'],
]
  .map(
    ([n, p, c, f]) =>
      `<w:font w:name="${n}"><w:panose1 w:val="${p}"/><w:charset w:val="${c}"/><w:family w:val="${f}"/><w:pitch w:val="variable"/></w:font>`
  )
  .join('');
const BUILTIN_FONT_NAMES = new Set([
  'Arial',
  'Calibri',
  'Calibri Light',
  'Courier New',
  'Symbol',
  'Times New Roman',
]);
const GENERIC_FONTS: Readonly<
  Record<string, readonly [string, string, string]>
> = {
  monospace: ['Courier New', 'modern', 'fixed'],
  'sans-serif': ['Arial', 'swiss', 'variable'],
  serif: ['Times New Roman', 'roman', 'variable'],
};

export const buildFontTableXml = (
  customFonts: readonly FontEntry[]
): string => {
  const seen = new Set(BUILTIN_FONT_NAMES);
  let extra = '';
  for (const { fontName, genericFontName } of customFonts) {
    if (seen.has(fontName)) continue;
    seen.add(fontName);
    const meta = Object.hasOwn(GENERIC_FONTS, genericFontName)
      ? GENERIC_FONTS[genericFontName]
      : undefined;
    const inner = meta
      ? `<w:altName w:val="${meta[0]}"/><w:family w:val="${meta[1]}"/><w:pitch w:val="${meta[2]}"/>`
      : '';
    extra += inner
      ? `<w:font w:name="${escapeXmlAttr(fontName)}">${inner}</w:font>`
      : `<w:font w:name="${escapeXmlAttr(fontName)}"/>`;
  }
  return `${XML_DECL}<w:fonts xmlns:r="${NS.r}" xmlns:w="${NS.w}">${BUILTIN_FONTS_XML}${extra}</w:fonts>`;
};

const THEME_COLORS_XML =
  '<a:dk1><a:sysClr lastClr="000000" val="windowText"/></a:dk1><a:lt1><a:sysClr lastClr="FFFFFF" val="window"/></a:lt1>' +
  '<a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>' +
  '<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2>' +
  '<a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4>' +
  '<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>' +
  '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>';
const PH_FILL = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const THEME_FMT_XML =
  `<a:fmtScheme name="Office"><a:fillStyleLst>${PH_FILL}${PH_FILL}${PH_FILL}</a:fillStyleLst>` +
  `<a:lnStyleLst><a:ln algn="ctr" cap="flat" cmpd="sng" w="6350">${PH_FILL}</a:ln><a:ln algn="ctr" cap="flat" cmpd="sng" w="12700">${PH_FILL}</a:ln><a:ln algn="ctr" cap="flat" cmpd="sng" w="19050">${PH_FILL}</a:ln></a:lnStyleLst>` +
  '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>' +
  `<a:bgFillStyleLst>${PH_FILL}${PH_FILL}${PH_FILL}</a:bgFillStyleLst></a:fmtScheme>`;

export const buildThemeXml = (font: string): string => {
  const f = escapeXmlAttr(font);
  const fSet = `<a:latin typeface="${f}"/><a:ea typeface="${f}"/><a:cs typeface=""/>`;
  return `${XML_DECL}<a:theme name="Office Theme" xmlns:a="${NS.a}"><a:themeElements><a:clrScheme name="Office">${THEME_COLORS_XML}</a:clrScheme><a:fontScheme name="Office"><a:majorFont>${fSet}</a:majorFont><a:minorFont>${fSet}</a:minorFont></a:fontScheme>${THEME_FMT_XML}</a:themeElements></a:theme>`;
};

export const buildSettingsXml = (evenAndOddHeaders = false): string =>
  `${XML_DECL}<w:settings xmlns:o="${NS.o}" xmlns:r="${NS.r}" xmlns:sl="${NS.sl}" xmlns:v="${NS.v}" xmlns:w="${NS.w}" xmlns:w10="${NS.w10}">` +
  `<w:zoom w:percent="100"/>${evenAndOddHeaders ? '<w:evenAndOddHeaders/>' : ''}<w:defaultTabStop w:val="720"/>` +
  '<w:compat><w:doNotExpandShiftReturn/><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>' +
  '<w:decimalSymbol w:val="."/><w:listSeparator w:val=","/></w:settings>';

export const buildCoreXml = (title: string, now: Date): string => {
  const iso = now.toISOString();
  return (
    `${XML_DECL}<cp:coreProperties xmlns:cp="${NS.coreProperties}" xmlns:dc="${NS.dc}" xmlns:dcmitype="${NS.dcmitype}" xmlns:dcterms="${NS.dcterms}" xmlns:xsi="${NS.xsi}">` +
    `${title ? `<dc:title>${escapeXml(title)}</dc:title>` : '<dc:title/>'}<dc:subject/><dc:creator/><cp:keywords/><dc:description/><cp:lastModifiedBy/><cp:revision>1</cp:revision>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>`
  );
};

export const buildFooterPageNumberXml = (): string =>
  `${XML_DECL}<w:ftr xmlns:o="${NS.o}" xmlns:r="${NS.r}" xmlns:v="${NS.v}" xmlns:ve="${NS.ve}" xmlns:w="${NS.w}" xmlns:w10="${NS.w10}" xmlns:wp="${NS.wp}">` +
  '<w:p><w:fldSimple w:instr="PAGE"><w:r/></w:fldSimple></w:p></w:ftr>';
