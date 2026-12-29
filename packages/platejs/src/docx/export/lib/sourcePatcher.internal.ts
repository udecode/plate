import type { BoundedDocxPackage } from '../../internal/docxPackage';
import * as P from '../../internal/packageParts';
import {
  dequal,
  type EditorDocumentValue,
} from '../../internal/plateAdapter.internal';
import type { DocxSourceLease } from '../../internal/source';
import { isDocxHyperlinkTarget } from '../../internal/sourceEligibility';
import {
  collectHiddenStyleInfo,
  type DocxSourceBodyUnit,
  hashDocxBlock,
  REVIEW_BOOKMARK_PREFIX,
} from '../../internal/sourceEnvelope';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import * as X from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import { type BuiltOoxmlPackage, FOOTER_FILE_NAME } from './ooxmlBuilder';
import {
  attachFinalReviewPart,
  buildPrunedContentTypesXml,
  carrySafeRootParts,
  collectMainPartsMatching,
  copyTransitiveSourcePart,
  createRelationshipsDoc,
  finalizePreservedPackageTail,
} from './sourcePreservation';
import {
  applyGeneratedFooterToSection,
  collectWordAttr,
  mergeXmlEntries,
  remapCommentIds,
  resolveNonCollidingFooterTarget,
  sanitizeNonReviewElement,
  sourceHasEvenAndOddHeaders,
  stripHiddenStyleProps,
  stripReviewBookmarks,
} from './sourceXmlHelpers.internal';

const {
  activeClaim,
  activePart,
  appendRelationshipElement,
  contentTypeFor,
  createOmissionDiagnoser,
  decodeXml,
  encodeXml,
  HYPERLINK_RELATIONSHIP,
  nextRelationshipId,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
  relativeTargetFrom,
  relTypeLocal,
  unionRootNamespaces,
} = P;
type DocxRelationship = P.DocxRelationship;
const {
  isRelationshipNamespace,
  isWordElement,
  parseXmlTree,
  serializeXmlTree,
  WORD_MAIN_NAMESPACE,
  wordAttr,
  wordChild,
  wordElements,
  xmlAppendChild,
  xmlAttr,
  xmlChildElements,
  xmlCloneElement,
  xmlCreateElement,
  xmlElements,
  xmlGetAttribute,
  xmlInsertBefore,
  xmlRemoveNode,
} = X;
type XmlElement = X.XmlElement;
type XmlNode = X.XmlNode;

const PRESERVED_CORE_RELS = new Set(
  'fonttable numbering settings styles styleswitheffects theme websettings'.split(
    ' '
  )
);
const REGENERATED_RELS = new Set(
  'comments commentsextended commentsextensible commentsids customxml footnotes people'.split(
    ' '
  )
);
const CANONICAL_CORE_PATH: Readonly<Record<string, string>> = {
  fonttable: 'word/fontTable.xml',
  numbering: 'word/numbering.xml',
  settings: 'word/settings.xml',
  styles: 'word/styles.xml',
  websettings: 'word/webSettings.xml',
};
const SURVIVING_DOC_REL_KINDS = new Set(
  'footer header hyperlink image'.split(' ')
);

const stripProps = (n: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(n).filter(
      ([k, v]) => k !== 'children' && k !== 'id' && v !== undefined
    )
  );

const commentsOverlapping = (
  comments: readonly DocxComment[],
  from: number,
  toExcl: number
) =>
  comments.filter((c) => {
    const r = c.target?.range;
    if (!r) return false;
    const s = r.anchor.path[0] ?? -1;
    const e = r.focus.path[0] ?? -1;
    return Math.max(s, e) >= from && Math.min(s, e) < toExcl;
  });

const normComment = (c: DocxComment, start: number) => ({
  author: c.author,
  body: c.body,
  createdAt: c.createdAt,
  durableId: c.durableId,
  id: c.id,
  parentId: c.parentId,
  ...(c.reactions ? { reactions: c.reactions } : {}),
  resolved: c.resolved,
  target: c.target
    ? {
        anchor: {
          offset: c.target.range.anchor.offset,
          path: [
            (c.target.range.anchor.path[0] ?? 0) - start,
            ...c.target.range.anchor.path.slice(1),
          ],
        },
        focus: {
          offset: c.target.range.focus.offset,
          path: [
            (c.target.range.focus.path[0] ?? 0) - start,
            ...c.target.range.focus.path.slice(1),
          ],
        },
      }
    : null,
});

const attachSectPr = (elements: XmlElement[], sectPr: XmlElement) => {
  const last = elements.at(-1);
  if (last && isWordElement(last, 'p')) {
    let pPr = wordChild(last, 'pPr');
    if (!pPr) {
      xmlInsertBefore(
        last,
        (pPr = xmlCreateElement('w:pPr', WORD_MAIN_NAMESPACE)),
        last.children[0] ?? null
      );
    }
    const existing = wordChild(pPr, 'sectPr');
    if (existing) xmlRemoveNode(existing);
    xmlAppendChild(pPr, xmlCloneElement(sectPr));
  } else {
    elements.push(
      xmlCreateElement(
        'w:p',
        WORD_MAIN_NAMESPACE,
        [],
        [
          xmlCreateElement(
            'w:pPr',
            WORD_MAIN_NAMESPACE,
            [],
            [xmlCloneElement(sectPr)]
          ),
        ]
      )
    );
  }
};

const replaceSectionChild = (
  sectPr: XmlElement,
  genSectPr: XmlElement,
  local: string,
  fallbackBefore: () => XmlNode | null
) => {
  const gen = wordChild(genSectPr, local);
  if (!gen) return;
  const existing = wordChild(sectPr, local);
  xmlInsertBefore(sectPr, xmlCloneElement(gen), existing ?? fallbackBefore());
  if (existing) xmlRemoveNode(existing);
};

const collectRelIds = (root: XmlElement) => {
  const ids = new Set<string>();
  for (const el of xmlElements(root)) {
    for (const a of el.attributes) {
      if (isRelationshipNamespace(a.uri) && a.value) ids.add(a.value);
    }
  }
  return ids;
};

export const tryPatchDocxEnvelope = (
  lease: DocxSourceLease,
  ctx: Readonly<{
    built: BuiltOoxmlPackage;
    compiled: CompiledDocxDocument;
    currentComments: readonly DocxComment[];
    currentDocument: EditorDocumentValue;
    dirtyRevisionAuthors?: boolean;
    hasCommentsOption: boolean;
    hasMarginsOption: boolean;
    hasPageNumberOption: boolean;
    hasPageSizeOrOrientationOption: boolean;
    projection: 'accepted' | 'proposed' | 'review';
    sourcePackage: BoundedDocxPackage;
  }>
): Readonly<{
  diagnostics: readonly DocxDiagnostic[];
  entries: Map<string, Uint8Array>;
}> | null => {
  const { envelope } = lease;
  if (!envelope || envelope.isStrict || envelope.bodyUnits.length === 0) {
    return null;
  }
  const {
    built,
    compiled,
    currentComments,
    currentDocument,
    dirtyRevisionAuthors = false,
    hasCommentsOption,
    hasMarginsOption,
    hasPageNumberOption,
    hasPageSizeOrOrientationOption,
    projection,
    sourcePackage,
  } = ctx;

  const sourceMainPart = sourcePackage.mainDocumentPart;
  const srcDocBytes = sourcePackage.entries.get(sourceMainPart);
  const genDocBytes = built.entries.get('word/document.xml');
  const srcCtBytes = sourcePackage.entries.get('[Content_Types].xml');
  const genCtBytes = built.entries.get('[Content_Types].xml');
  const genRootRelsBytes = built.entries.get('_rels/.rels');
  if (
    !(
      srcDocBytes &&
      genDocBytes &&
      srcCtBytes &&
      genCtBytes &&
      genRootRelsBytes &&
      built.entries.get('word/_rels/document.xml.rels')
    )
  ) {
    return null;
  }

  const srcDoc = parseXmlTree(decodeXml(srcDocBytes));
  const genDoc = parseXmlTree(decodeXml(genDocBytes));
  const srcBody = wordChild(srcDoc.root, 'body');
  const genBody = wordChild(genDoc.root, 'body');
  if (!(srcBody && genBody)) return null;

  const srcBodyKids = xmlChildElements(srcBody);
  const lastSrc = srcBodyKids.at(-1);
  const hasFinalSectPr = Boolean(lastSrc && isWordElement(lastSrc, 'sectPr'));
  const srcContent = hasFinalSectPr ? srcBodyKids.slice(0, -1) : srcBodyKids;
  if (
    srcContent.some((c) => isWordElement(c, 'sectPr')) ||
    !unionRootNamespaces(srcDoc.root, genDoc.root)
  ) {
    return null;
  }

  const genBodyKids = xmlChildElements(genBody);
  const genFinalSectPr = genBodyKids.findLast((c) =>
    isWordElement(c, 'sectPr')
  );
  const genContent = genBodyKids.filter((c) => !isWordElement(c, 'sectPr'));
  if (!genFinalSectPr) return null;

  const genByMain = new Map<number, XmlElement[]>();
  genContent.forEach((el, k) => {
    const idx = built.bodyChildMainBlockIndices[k];
    if (idx == null) return;
    const list = genByMain.get(idx) ?? [];
    list.push(el);
    genByMain.set(idx, list);
  });

  const revStartsByMain = new Map<number, string[]>();
  const revEndsByMain = new Map<number, string[]>();
  for (const b of compiled.blocks) {
    if (b.mainBlockIndex === undefined) continue;
    if (b.reviewBlockStart?.length) {
      revStartsByMain.set(b.mainBlockIndex, [
        ...(revStartsByMain.get(b.mainBlockIndex) ?? []),
        ...b.reviewBlockStart,
      ]);
    }
    if (b.reviewBlockEnd?.length) {
      revEndsByMain.set(b.mainBlockIndex, [
        ...(revEndsByMain.get(b.mainBlockIndex) ?? []),
        ...b.reviewBlockEnd,
      ]);
    }
  }

  const baselineById = new Map<
    string,
    { index: number; node: Record<string, unknown> }
  >();
  lease.document.children.forEach((child, index) => {
    const rec = child as Record<string, unknown>;
    if (typeof rec.id === 'string' && rec.id) {
      baselineById.set(rec.id, { index, node: rec });
    }
  });

  const unitByFirstId = new Map<string, DocxSourceBodyUnit>();
  const carriers: DocxSourceBodyUnit[] = [];
  for (const u of envelope.bodyUnits) {
    if (u.blockIds.length === 0) carriers.push(u);
    else unitByFirstId.set(u.blockIds[0], u);
  }

  const commentIdMap = new Map(
    compiled.comments.map((c) => [c.comment.id, c.id])
  );
  const compiledFnIds = new Set(
    compiled.footnotes.map((f) => String(f.id + envelope.maxIds.footnoteId))
  );
  let nextRevBmId = built.nextBookmarkId;
  const revBmIds = new Map<string, number>();
  const allocBm = (name: string) => {
    let id = revBmIds.get(name);
    if (id === undefined) {
      id = nextRevBmId;
      nextRevBmId += 1;
      revBmIds.set(name, id);
    }
    return id;
  };

  const patched: XmlElement[] = [];
  const consumed = new Set<DocxSourceBodyUnit>();
  const emittedCarriers = new Set<DocxSourceBodyUnit>();
  let lastXmlEnd = 0;
  let hadBefore = false;
  let carrierIdx = 0;

  const flushCarriers = (boundary: number, hasAfter: boolean) => {
    while (
      carrierIdx < carriers.length &&
      carriers[carrierIdx].xmlStart < lastXmlEnd
    ) {
      carrierIdx += 1;
    }
    while (
      carrierIdx < carriers.length &&
      carriers[carrierIdx].xmlEnd <= boundary
    ) {
      const c = carriers[carrierIdx];
      carrierIdx += 1;
      if (
        emittedCarriers.has(c) ||
        !(c.trailingSectPrXml ? hadBefore : hadBefore && hasAfter)
      ) {
        continue;
      }
      emittedCarriers.add(c);
      const blocked =
        c.hasHiddenText || (projection !== 'review' && c.hasRevisions);
      if (c.trailingSectPrXml && blocked) {
        const sp = parseXmlTree(c.trailingSectPrXml).root;
        if (projection !== 'review') sanitizeNonReviewElement(sp, projection);
        patched.push(
          xmlCreateElement(
            'w:p',
            WORD_MAIN_NAMESPACE,
            [],
            [xmlCreateElement('w:pPr', WORD_MAIN_NAMESPACE, [], [sp])]
          )
        );
      } else if (!blocked) {
        for (const el of srcContent.slice(c.xmlStart, c.xmlEnd)) {
          const clone = xmlCloneElement(el);
          stripReviewBookmarks(clone);
          patched.push(clone);
        }
      }
    }
  };

  const currKids = currentDocument.children;
  for (let i = 0; i < currKids.length;) {
    const raw = currKids[i] as Record<string, unknown>;
    const genForI = genByMain.get(i);
    if (raw.type === 'footnoteDefinition' && !genForI) {
      i += 1;
      continue;
    }
    const id = typeof raw.id === 'string' ? raw.id : null;
    const unit = id ? unitByFirstId.get(id) : undefined;
    if (
      unit &&
      !consumed.has(unit) &&
      i + unit.blockIds.length <= currKids.length &&
      unit.blockIds.every(
        (eid, k) => (currKids[i + k] as Record<string, unknown>).id === eid
      )
    ) {
      const len = unit.blockIds.length;
      flushCarriers(unit.xmlStart, true);
      consumed.add(unit);
      const blocked =
        unit.hasHiddenText ||
        (projection !== 'review' && unit.hasRevisions) ||
        (dirtyRevisionAuthors && unit.hasRevisions);
      const hashesClean = unit.blockIds.every(
        (_, k) => hashDocxBlock(currKids[i + k]) === unit.blockHashes[k]
      );
      const baseFirst = baselineById.get(unit.blockIds[0]);
      const currCmts = commentsOverlapping(currentComments, i, i + len);
      const baseCmts = baseFirst
        ? commentsOverlapping(
            lease.comments,
            baseFirst.index,
            baseFirst.index + len
          )
        : [];
      const commentsClean = unit.hasComments
        ? hasCommentsOption &&
          baseFirst !== undefined &&
          dequal(
            currCmts.map((c) => normComment(c, i)),
            baseCmts.map((c) => normComment(c, baseFirst.index))
          ) &&
          currCmts.every((c) => commentIdMap.has(c.id))
        : currCmts.length === 0;
      const fnsClean = unit.footnoteIds.every((fid) => compiledFnIds.has(fid));
      const multiRevBm =
        len > 1 &&
        unit.blockIds.some(
          (_, k) =>
            (revStartsByMain.get(i + k)?.length ?? 0) > 0 ||
            (revEndsByMain.get(i + k)?.length ?? 0) > 0
        );

      let spliced = false;
      if (hashesClean && !blocked && commentsClean && fnsClean && !multiRevBm) {
        const clones = srcContent
          .slice(unit.xmlStart, unit.xmlEnd)
          .map(xmlCloneElement);
        let ok = true;
        for (const cl of clones) {
          stripReviewBookmarks(cl);
          if (unit.hasComments && !remapCommentIds(cl, commentIdMap)) {
            ok = false;
            break;
          }
        }
        if (ok) {
          for (const n of revStartsByMain.get(i) ?? []) {
            patched.push(
              xmlCreateElement('w:bookmarkStart', WORD_MAIN_NAMESPACE, [
                xmlAttr('w:id', String(allocBm(n)), WORD_MAIN_NAMESPACE),
                xmlAttr('w:name', n, WORD_MAIN_NAMESPACE),
              ])
            );
          }
          patched.push(...clones);
          for (const n of revEndsByMain.get(i) ?? []) {
            patched.push(
              xmlCreateElement('w:bookmarkEnd', WORD_MAIN_NAMESPACE, [
                xmlAttr('w:id', String(allocBm(n)), WORD_MAIN_NAMESPACE),
              ])
            );
          }
          spliced = true;
        }
      }

      if (!spliced) {
        if (
          unit.patchableParagraph &&
          len === 1 &&
          !blocked &&
          genForI?.length === 1 &&
          isWordElement(genForI[0], 'p') &&
          baseFirst &&
          dequal(stripProps(baseFirst.node), stripProps(raw))
        ) {
          const srcP = xmlCloneElement(srcContent[unit.xmlStart]);
          const srcPPr = wordChild(srcP, 'pPr');
          if (srcPPr && projection !== 'review') {
            sanitizeNonReviewElement(srcPPr, projection);
          }
          srcP.children = srcPPr ? [srcPPr] : [];
          for (const ch of genForI[0].children) {
            if (ch.kind === 'element' && !isWordElement(ch, 'pPr')) {
              xmlAppendChild(srcP, xmlCloneElement(ch));
            }
          }
          patched.push(srcP);
        } else {
          const emitted: XmlElement[] = [];
          for (let k = 0; k < len; k += 1) {
            for (const g of genByMain.get(i + k) ?? []) {
              emitted.push(xmlCloneElement(g));
            }
          }
          if (unit.trailingSectPrXml) {
            const sp = parseXmlTree(unit.trailingSectPrXml).root;
            if (projection !== 'review') {
              sanitizeNonReviewElement(sp, projection);
            }
            attachSectPr(emitted, sp);
          }
          patched.push(...emitted);
        }
      }
      lastXmlEnd = Math.max(lastXmlEnd, unit.xmlEnd);
      hadBefore = true;
      i += len;
      continue;
    }
    for (const g of genForI ?? []) patched.push(xmlCloneElement(g));
    if (genForI?.length) hadBefore = true;
    i += 1;
  }

  flushCarriers(srcContent.length, false);
  if (patched.length === 0) {
    patched.push(xmlCreateElement('w:p', WORD_MAIN_NAMESPACE));
  }

  const finalSectPr = xmlCloneElement(
    hasFinalSectPr && lastSrc ? lastSrc : genFinalSectPr
  );
  if (projection !== 'review') {
    sanitizeNonReviewElement(finalSectPr, projection);
  }
  patched.push(finalSectPr);
  srcBody.children.length = 0;
  for (const el of patched) xmlAppendChild(srcBody, el);

  if (hasPageSizeOrOrientationOption || hasMarginsOption) {
    for (const sp of wordElements(srcDoc, 'sectPr')) {
      if (hasPageSizeOrOrientationOption) {
        replaceSectionChild(
          sp,
          genFinalSectPr,
          'pgSz',
          () => wordChild(sp, 'pgMar') ?? null
        );
      }
      if (hasMarginsOption) {
        replaceSectionChild(sp, genFinalSectPr, 'pgMar', () => {
          const pgSz = wordChild(sp, 'pgSz');
          return pgSz
            ? (sp.children[sp.children.indexOf(pgSz) + 1] ?? null)
            : null;
        });
      }
    }
  }

  const srcCt = readContentTypes(srcCtBytes);
  const genCt = readContentTypes(genCtBytes);
  const { diagnose, diagnostics } = createOmissionDiagnoser();
  const copiedCt = new Map<string, string>();
  const copiedParts = new Set<string>();
  const finalEntries = new Map<string, Uint8Array>();
  const finalDocRels = createRelationshipsDoc();
  const usedDocRelIds = new Set<string>();
  const hiddenStyles = collectHiddenStyleInfo(sourcePackage);

  const genDocRels = readRelationships(built.entries, 'word/document.xml');
  const genFooterRel = genDocRels.find(
    (r) =>
      !r.external &&
      relTypeLocal(r.type) === 'footer' &&
      r.targetPart?.toLowerCase().includes(FOOTER_FILE_NAME.toLowerCase())
  );
  const renamedFooter = genFooterRel?.targetPart
    ? resolveNonCollidingFooterTarget(
        sourcePackage.entries,
        built.entries,
        genFooterRel.targetPart
      )
    : null;
  const activeFooterTarget = renamedFooter ?? genFooterRel?.target;
  const activeFooterPart = renamedFooter
    ? `word/${renamedFooter}`
    : genFooterRel?.targetPart;

  const srcMainRels = readRelationships(sourcePackage.entries, sourceMainPart);
  const displacedFooters = new Set<string>();
  if (hasPageNumberOption && genFooterRel && activeFooterPart) {
    const byId = new Map(srcMainRels.map((r) => [r.id, r]));
    for (const id of applyGeneratedFooterToSection(
      finalSectPr,
      genFooterRel.id,
      sourceHasEvenAndOddHeaders(sourcePackage.entries, sourceMainPart)
    )) {
      const tp = byId.get(id)?.targetPart;
      if (tp) displacedFooters.add(tp);
    }
  }

  const survivingRelIds = collectRelIds(srcDoc.root);
  const survivingBookmarks = collectWordAttr(
    srcDoc.root,
    'bookmarkStart',
    'name',
    (n) => !n.startsWith(REVIEW_BOOKMARK_PREFIX)
  );
  const survivingEndnotes = collectWordAttr(
    srcDoc.root,
    'endnoteReference',
    'id'
  );
  const keptCore = new Set<string>();
  let keptSettings: string | null = null;

  const copySrcRel = (
    rel: DocxRelationship,
    relsRoot: XmlElement,
    opts: {
      diagnose?: boolean;
      sanitize: boolean;
      targetFrom?: string;
      used?: Set<string>;
    }
  ) => {
    const rep = opts.diagnose ? diagnose : undefined;
    if (rel.external) {
      if (
        rel.type === HYPERLINK_RELATIONSHIP &&
        isDocxHyperlinkTarget(rel.target)
      ) {
        opts.used?.add(rel.id);
        appendRelationshipElement(relsRoot, {
          id: rel.id,
          target: rel.target,
          targetMode: 'External',
          type: rel.type,
        });
        return true;
      }
      rep?.(rel.target, 'external-relationship');
      return false;
    }
    if (!rel.targetPart) {
      rep?.(rel.target, 'unreachable');
      return false;
    }
    const copied = copyTransitiveSourcePart(
      rel.targetPart,
      sourcePackage.entries,
      srcCt,
      finalEntries,
      copiedParts,
      copiedCt,
      {
        hiddenStyles,
        projection,
        sanitizeStoryXml: opts.sanitize,
      }
    );
    if (!copied.ok) {
      rep?.(copied.part, copied.reason);
      return false;
    }
    opts.used?.add(rel.id);
    appendRelationshipElement(relsRoot, {
      id: rel.id,
      target: opts.targetFrom
        ? relativeTargetFrom(opts.targetFrom, rel.targetPart)
        : rel.target,
      type: rel.type,
    });
    return true;
  };

  for (const rel of srcMainRels) {
    const kind = relTypeLocal(rel.type);
    if (REGENERATED_RELS.has(kind)) continue;
    if (kind === 'endnotes') {
      if (!survivingEndnotes.size || !rel.targetPart) continue;
      const rawEn = sourcePackage.entries.get(rel.targetPart);
      const enCt = contentTypeFor(srcCt, rel.targetPart);
      if (!rawEn || !enCt || activeClaim(enCt)) continue;
      const enDoc = parseXmlTree(decodeXml(rawEn));
      for (const c of [...xmlChildElements(enDoc.root)]) {
        const idStr = isWordElement(c, 'endnote')
          ? wordAttr(c, 'id')
          : undefined;
        if (
          idStr &&
          Number.parseInt(idStr, 10) > 0 &&
          !survivingEndnotes.has(idStr)
        ) {
          xmlRemoveNode(c);
        }
      }
      if (projection !== 'review') {
        sanitizeNonReviewElement(enDoc.root, projection, hiddenStyles);
      }
      finalEntries.set(
        rel.targetPart,
        encodeXml(serializeXmlTree(enDoc, true))
      );
      copiedParts.add(rel.targetPart.toLowerCase());
      copiedCt.set(rel.targetPart, enCt);
      const enRelIds = collectRelIds(enDoc.root);
      const enRels = readRelationships(sourcePackage.entries, rel.targetPart);
      if (enRels.length && enRelIds.size) {
        const filteredDoc = createRelationshipsDoc();
        let keptAny = false;
        for (const er of enRels) {
          if (
            enRelIds.has(er.id) &&
            copySrcRel(er, filteredDoc.root, { sanitize: false })
          ) {
            keptAny = true;
          }
        }
        if (keptAny) {
          const rp = relationshipPartFor(rel.targetPart);
          finalEntries.set(rp, encodeXml(serializeXmlTree(filteredDoc, true)));
          copiedParts.add(rp.toLowerCase());
        }
      }
      usedDocRelIds.add(rel.id);
      appendRelationshipElement(finalDocRels.root, {
        id: rel.id,
        target: relativeTargetFrom('word/document.xml', rel.targetPart),
        type: rel.type,
      });
      continue;
    }
    if (PRESERVED_CORE_RELS.has(kind)) {
      if (rel.external || !rel.targetPart) continue;
      const srcBytes = sourcePackage.entries.get(rel.targetPart);
      const ct = contentTypeFor(srcCt, rel.targetPart);
      if (!srcBytes || !ct || activePart(rel.targetPart) || activeClaim(ct)) {
        continue;
      }
      const canonical = CANONICAL_CORE_PATH[kind];
      const genBytes = canonical ? built.entries.get(canonical) : undefined;
      let merged: Uint8Array | null = srcBytes;
      if (genBytes) {
        if (kind === 'styles') {
          merged = mergeXmlEntries(
            srcBytes,
            genBytes,
            [{ attr: 'styleId', local: 'style' }],
            projection !== 'review' ? stripHiddenStyleProps : undefined
          );
        } else if (kind === 'numbering') {
          merged = mergeXmlEntries(srcBytes, genBytes, [
            {
              attr: 'abstractNumId',
              insertBefore: 'num',
              local: 'abstractNum',
            },
            { attr: 'numId', local: 'num' },
          ]);
        } else if (kind === 'fonttable') {
          merged = mergeXmlEntries(srcBytes, genBytes, [
            { attr: 'name', ci: true, local: 'font' },
          ]);
        }
      }
      if (merged === null) return null;
      const hasSub = sourcePackage.entries.has(
        relationshipPartFor(rel.targetPart)
      );
      if (hasSub) {
        const sub = copyTransitiveSourcePart(
          rel.targetPart,
          sourcePackage.entries,
          srcCt,
          finalEntries,
          copiedParts,
          copiedCt,
          { projection, sanitizeStoryXml: false }
        );
        if (!sub.ok) {
          diagnose(sub.part, sub.reason);
          continue;
        }
      }
      const dest = !hasSub && canonical ? canonical : rel.targetPart;
      finalEntries.set(dest, merged);
      copiedParts.add(rel.targetPart.toLowerCase());
      copiedParts.add(dest.toLowerCase());
      copiedCt.set(dest, ct);
      usedDocRelIds.add(rel.id);
      keptCore.add(kind);
      appendRelationshipElement(finalDocRels.root, {
        id: rel.id,
        target: relativeTargetFrom('word/document.xml', dest),
        type: rel.type,
      });
      if (kind === 'settings') keptSettings = dest;
      continue;
    }
    if (survivingRelIds.has(rel.id)) {
      copySrcRel(rel, finalDocRels.root, {
        diagnose: true,
        sanitize: true,
        targetFrom: 'word/document.xml',
        used: usedDocRelIds,
      });
    }
  }

  const copyBuilt = (src: string, dest = src) => {
    const bytes = built.entries.get(src);
    if (!bytes) return false;
    finalEntries.set(dest, bytes);
    const ct = contentTypeFor(genCt, src);
    if (ct) copiedCt.set(dest, ct);
    return true;
  };
  for (const rel of genDocRels) {
    const kind = relTypeLocal(rel.type);
    if (
      (PRESERVED_CORE_RELS.has(kind) && keptCore.has(kind)) ||
      kind === 'customxml' ||
      (SURVIVING_DOC_REL_KINDS.has(kind) && !survivingRelIds.has(rel.id))
    ) {
      continue;
    }
    const finalId = usedDocRelIds.has(rel.id)
      ? nextRelationshipId(usedDocRelIds, 'rIdGen')
      : rel.id;
    usedDocRelIds.add(finalId);
    if (rel.external) {
      appendRelationshipElement(finalDocRels.root, {
        id: finalId,
        target: rel.target,
        targetMode: 'External',
        type: rel.type,
      });
      continue;
    }
    if (!rel.targetPart) continue;
    const destPath =
      genFooterRel && rel.id === genFooterRel.id && activeFooterPart
        ? activeFooterPart
        : rel.targetPart;
    const relTarget =
      genFooterRel && rel.id === genFooterRel.id && activeFooterTarget
        ? activeFooterTarget
        : rel.target;
    if (
      (kind === 'header' || kind === 'footer') &&
      copiedParts.has(destPath.toLowerCase())
    ) {
      continue;
    }
    if (!copyBuilt(rel.targetPart, destPath)) continue;
    const subRelsPart = relationshipPartFor(rel.targetPart);
    const subBytes = built.entries.get(subRelsPart);
    if (subBytes) {
      finalEntries.set(subRelsPart, subBytes);
      for (const sr of readRelationships(built.entries, rel.targetPart)) {
        if (!sr.external && sr.targetPart) copyBuilt(sr.targetPart);
      }
    }
    appendRelationshipElement(finalDocRels.root, {
      id: finalId,
      target: relTarget,
      type: rel.type,
    });
  }

  if (keptSettings) {
    const finalTypes = new Set(
      xmlChildElements(finalDocRels.root)
        .filter((e) => e.local === 'Relationship')
        .map((e) => relTypeLocal(xmlGetAttribute(e, 'Type') ?? ''))
    );
    const hasFn = finalTypes.has('footnotes');
    const hasEn = finalTypes.has('endnotes');
    const sb = !hasFn || !hasEn ? finalEntries.get(keptSettings) : undefined;
    if (sb) {
      const sDoc = parseXmlTree(decodeXml(sb));
      let mut = false;
      for (const c of [...xmlChildElements(sDoc.root)]) {
        if (
          (!hasFn && isWordElement(c, 'footnotePr')) ||
          (!hasEn && isWordElement(c, 'endnotePr'))
        ) {
          xmlRemoveNode(c);
          mut = true;
        }
      }
      if (mut) {
        finalEntries.set(keptSettings, encodeXml(serializeXmlTree(sDoc, true)));
      }
    }
  }

  const coreBytes = built.entries.get('docProps/core.xml');
  if (coreBytes) finalEntries.set('docProps/core.xml', coreBytes);

  const rootRelsDoc = parseXmlTree(decodeXml(genRootRelsBytes));
  const regenRoot = new Set<string>([
    '[Content_Types].xml',
    '_rels/.rels',
    sourceMainPart,
    relationshipPartFor(sourceMainPart),
  ]);
  const droppedRoot = new Set<string>();
  carrySafeRootParts({
    copiedContentTypes: copiedCt,
    copiedParts,
    diagnose,
    droppedRootParts: droppedRoot,
    finalEntries,
    missingContentTypeReason: 'unreachable',
    regeneratedRootParts: regenRoot,
    rootRelsDoc,
    sourceContentTypes: srcCt,
    sourceEntries: sourcePackage.entries,
    strictAdmit: false,
    survivingBookmarks,
  });

  finalEntries.set(
    'word/document.xml',
    encodeXml(serializeXmlTree(srcDoc, true))
  );
  finalEntries.set(
    'word/_rels/document.xml.rels',
    encodeXml(serializeXmlTree(finalDocRels, true))
  );
  attachFinalReviewPart(finalEntries, compiled, {
    copiedContentTypes: copiedCt,
    docRelsDoc: finalDocRels,
    usedDocRelIds,
  });

  finalizePreservedPackageTail(finalEntries, {
    buildContentTypes: () =>
      buildPrunedContentTypesXml(finalEntries, genCt, srcCt, copiedCt),
    copiedParts,
    diagnose,
    displacedParts: displacedFooters,
    droppedRootParts: droppedRoot,
    includeFinalPartKeys: true,
    regeneratedMainParts: collectMainPartsMatching(
      sourcePackage.entries,
      sourceMainPart,
      (rt) => REGENERATED_RELS.has(relTypeLocal(rt)),
      { includeChildRels: true }
    ),
    regeneratedRootParts: regenRoot,
    reportDroppedCore: true,
    rootRelsDoc,
    sourceEntries: sourcePackage.entries,
    treatEndnotesAsInvalidated: true,
    xmlDeclaration: true,
  });

  return { diagnostics, entries: finalEntries };
};
