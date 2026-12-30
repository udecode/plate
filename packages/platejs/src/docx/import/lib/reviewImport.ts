import {
  type DocumentJSON,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
} from '../../../core';
import {
  parseOptionalXml,
  readRelationships,
} from '../../internal/packageParts';
import {
  computeReviewDocumentFingerprint,
  isCustomXmlItem,
  parseReviewPart,
  REVIEW_DOCUMENT_BINDING_NAME,
  REVIEW_PART_NAMESPACE,
  reviewBindingBookmarks,
  reviewBindingFingerprints,
  reviewPackageKeys,
} from '../../internal/reviewPart';
import {
  DOCX_REVIEW_RECORD_COLLECTION,
  type DocxReviewOp,
  type DocxReviewProposalRecord,
} from '../../internal/types';
import { deepEqual, isRecord } from '../../internal/units';
import {
  isWordElement,
  wordAttr,
  xmlElements,
  xmlGetAttribute,
  xmlTextContent,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';

const WORD_REV_ELEMENTS = new Set([
  'cellDel',
  'cellIns',
  'del',
  'ins',
  'moveFrom',
  'moveTo',
  'pPrChange',
  'rPrChange',
  'sectPrChange',
  'tblGridChange',
  'tblPrChange',
  'tcPrChange',
  'trPrChange',
]);

const hasWordRevisions = (doc: XmlDocument): boolean =>
  xmlElements(doc).some(
    (el) => isWordElement(el) && WORD_REV_ELEMENTS.has(el.local)
  );

export type RawReviewEvent = Readonly<{
  author: string;
  createdAt: number;
  id: string;
  op: DocxReviewOp;
}>;

export const parseWordRevisionDate = (raw: string | undefined): number => {
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
};

export const readWordRevisionDate = (el: XmlElement | undefined): number => {
  if (!el) return 0;
  return parseWordRevisionDate(
    xmlGetAttribute(el, 'dateUtc') ?? wordAttr(el, 'date')
  );
};

/** Group collected raw review ops by revision ID into canonical Model B records. */
export const buildReviewProposalRecords = (
  events: readonly RawReviewEvent[]
): Readonly<Record<string, Readonly<Record<string, Json>>>> | undefined => {
  if (events.length === 0) return undefined;
  const byId = new Map<
    string,
    { author: string; createdAt: number; id: string; ops: DocxReviewOp[] }
  >();
  for (const ev of events) {
    let entry = byId.get(ev.id);
    if (!entry) {
      entry = {
        author: ev.author || 'Unknown',
        createdAt: ev.createdAt,
        id: ev.id,
        ops: [],
      };
      byId.set(ev.id, entry);
    }
    entry.ops.push(ev.op);
  }
  const records: Record<string, Readonly<Record<string, Json>>> = {};
  let order = 0;
  for (const [id, entry] of byId) {
    const rec: DocxReviewProposalRecord = {
      author: entry.author,
      createdAt: entry.createdAt,
      id: entry.id,
      ops: entry.ops,
      order,
    };
    order += 1;
    records[id] = rec;
  }
  return Object.keys(records).length > 0 ? records : undefined;
};

const stripVolatileNodeProps = (nodes: readonly NodeJSON[]): unknown[] =>
  nodes.map((n) => {
    if (isTextNode(n)) {
      const out: Record<string, unknown> = { text: n.text };
      for (const [k, v] of Object.entries(n)) {
        if (k !== 'text' && v !== undefined) out[k] = v;
      }
      return out;
    }
    if (isElementNode(n)) {
      const out: Record<string, unknown> = {
        children: stripVolatileNodeProps(n.children),
        type: n.type,
      };
      for (const [k, v] of Object.entries(n)) {
        if (k !== 'children' && k !== 'id' && k !== 'type' && v !== undefined) {
          out[k] = v;
        }
      }
      return out;
    }
    return n;
  });

const collectWordRevisionAuthors = (
  entries: ReadonlyMap<string, Uint8Array>,
  mainDoc: XmlDocument
): ReadonlySet<string> => {
  const authors = new Set<string>();
  const scan = (doc: XmlDocument) => {
    for (const el of xmlElements(doc)) {
      if (!isWordElement(el) || !WORD_REV_ELEMENTS.has(el.local)) continue;
      const author = wordAttr(el, 'author');
      if (author) authors.add(author);
    }
  };
  scan(mainDoc);
  for (const part of entries.keys()) {
    if (/^word\/(?:header|footer|footnotes|endnotes)[^/]*\.xml$/i.test(part)) {
      const xml = parseOptionalXml(entries, part);
      if (xml) scan(xml);
    }
  }
  return authors;
};

/** Read and fingerprint-verify an optional `plate-review` customXml sidecar part. */
export const readVerifiedReviewSidecar = (
  entries: ReadonlyMap<string, Uint8Array>,
  mainDocumentPart: string,
  mainDoc: XmlDocument,
  decodedChildren?: readonly NodeJSON[],
  revisionCount = 0,
  resolveAuthor?: (userId: string) => string,
  importedLayout?: Readonly<Record<string, string>>
): Readonly<{
  diagnosticMessage?: string;
  part?: string;
  records?: NonNullable<DocumentJSON['records']>;
  verified: boolean;
}> => {
  const reviewParts: string[] = [];
  for (const part of entries.keys()) {
    if (!isCustomXmlItem(part)) continue;
    const xml = parseOptionalXml(entries, part);
    if (xml?.root.uri === REVIEW_PART_NAMESPACE) reviewParts.push(part);
  }
  if (reviewParts.length === 0) return { verified: false };
  if (reviewParts.length > 1) {
    return {
      diagnosticMessage:
        'Multiple authored review sidecar parts were found; fell back to Word tracked revisions.',
      part: reviewParts[1],
      verified: false,
    };
  }
  const [reviewPartPath] = reviewParts;
  const relTargets = new Set(
    readRelationships(entries, mainDocumentPart)
      .filter(
        (rel) =>
          !rel.external &&
          rel.targetPart &&
          rel.type.toLowerCase().endsWith('/customxml')
      )
      .map((rel) => rel.targetPart)
  );
  if (!relTargets.has(reviewPartPath)) {
    return {
      diagnosticMessage:
        'Unreferenced authored review sidecar part was ignored; fell back to Word tracked revisions.',
      part: reviewPartPath,
      verified: false,
    };
  }
  const doc = parseOptionalXml(entries, reviewPartPath);
  if (!doc) {
    return {
      diagnosticMessage:
        'Authored review sidecar XML could not be parsed; fell back to Word tracked revisions.',
      part: reviewPartPath,
      verified: false,
    };
  }
  const rawPayloadText = xmlTextContent(doc.root);
  const parsed = parseReviewPart(rawPayloadText);
  if (!parsed || parsed.bindings.length === 0) {
    return {
      diagnosticMessage:
        'Authored review sidecar payload was invalid; fell back to Word tracked revisions.',
      part: reviewPartPath,
      verified: false,
    };
  }
  let rawAuthoredEvents: unknown;
  try {
    const rawJson: unknown = JSON.parse(rawPayloadText);
    if (isRecord(rawJson) && isRecord(rawJson.records)) {
      rawAuthoredEvents = rawJson.records['authored-events'];
    }
  } catch {
    /* already parsed above */
  }

  const numberingDoc = parseOptionalXml(entries, 'word/numbering.xml');
  const docFp = computeReviewDocumentFingerprint(mainDoc, numberingDoc);
  const bookmarkBindings = parsed.bindings.filter(
    (b) => b.name !== REVIEW_DOCUMENT_BINDING_NAME
  );
  const docBindings = parsed.bindings.filter(
    (b) => b.name === REVIEW_DOCUMENT_BINDING_NAME
  );
  for (const b of docBindings) {
    if (docFp !== b.fingerprint) {
      return {
        diagnosticMessage:
          'Authored review sidecar fingerprint did not match the document; fell back to Word tracked revisions.',
        part: reviewPartPath,
        verified: false,
      };
    }
  }
  const docHasRevs = revisionCount > 0 || hasWordRevisions(mainDoc);
  if (bookmarkBindings.length > 0) {
    const names = new Set(bookmarkBindings.map((b) => b.name));
    const bookmarks = reviewBindingBookmarks(mainDoc, names);
    const keys = reviewPackageKeys(
      mainDoc,
      {
        numbering: parseOptionalXml(entries, 'word/numbering.xml') ?? undefined,
        relationships:
          parseOptionalXml(entries, 'word/_rels/document.xml.rels') ??
          undefined,
        styles: parseOptionalXml(entries, 'word/styles.xml') ?? undefined,
      },
      (p) => entries.get(p)
    );
    const fps = reviewBindingFingerprints(bookmarks, keys);
    for (const b of bookmarkBindings) {
      if (fps.get(b.name) !== b.fingerprint) {
        return {
          diagnosticMessage:
            'Authored review sidecar binding fingerprint did not match the document; fell back to Word tracked revisions.',
          part: reviewPartPath,
          verified: false,
        };
      }
      if (
        !docHasRevs ||
        (decodedChildren !== undefined &&
          !deepEqual(
            stripVolatileNodeProps(b.nodes),
            stripVolatileNodeProps(decodedChildren)
          ))
      ) {
        return {
          diagnosticMessage:
            'Authored review sidecar nodes diverged from the Word document; fell back to Word tracked revisions.',
          part: reviewPartPath,
          verified: false,
        };
      }
    }
  }
  if (!docHasRevs && docBindings.length > 0 && parsed.records) {
    const hasPending = Object.keys(parsed.records).some(
      (k) => k === DOCX_REVIEW_RECORD_COLLECTION || k.startsWith('authored-')
    );
    if (hasPending) {
      return {
        diagnosticMessage:
          'Authored review sidecar claimed revisions on a document without Word tracked changes.',
        part: reviewPartPath,
        verified: false,
      };
    }
  }
  if (parsed.records || isRecord(rawAuthoredEvents)) {
    const wordAuthors = collectWordRevisionAuthors(entries, mainDoc);
    const mapAuthor = (id: string) => (resolveAuthor ? resolveAuthor(id) : id);
    const proposals = parsed.records?.[DOCX_REVIEW_RECORD_COLLECTION];
    if (isRecord(proposals)) {
      const sidecarDisplayAuthors = new Set<string>();
      for (const entry of Object.values(proposals)) {
        if (
          !isRecord(entry) ||
          typeof entry.author !== 'string' ||
          !entry.author
        ) {
          return {
            diagnosticMessage:
              'Authored review sidecar contained an invalid proposal record; fell back to Word tracked revisions.',
            part: reviewPartPath,
            verified: false,
          };
        }
        const display = mapAuthor(entry.author);
        if (wordAuthors.size > 0 && !wordAuthors.has(display)) {
          return {
            diagnosticMessage:
              'Authored review sidecar author did not match Word tracked revisions; fell back to Word tracked revisions.',
            part: reviewPartPath,
            verified: false,
          };
        }
        sidecarDisplayAuthors.add(display);
      }
      for (const wa of wordAuthors) {
        if (sidecarDisplayAuthors.size > 0 && !sidecarDisplayAuthors.has(wa)) {
          return {
            diagnosticMessage:
              'Authored review sidecar omitted Word tracked revision authors; fell back to Word tracked revisions.',
            part: reviewPartPath,
            verified: false,
          };
        }
      }
    }
    if (isRecord(rawAuthoredEvents)) {
      for (const entry of Object.values(rawAuthoredEvents)) {
        if (
          !isRecord(entry) ||
          typeof entry.author !== 'string' ||
          !entry.author ||
          (wordAuthors.size > 0 && !wordAuthors.has(mapAuthor(entry.author)))
        ) {
          return {
            diagnosticMessage:
              'Authored review sidecar event author did not match Word tracked revisions; fell back to Word tracked revisions.',
            part: reviewPartPath,
            verified: false,
          };
        }
      }
    }
  }
  let { records } = parsed;
  if (
    records &&
    parsed.layout &&
    importedLayout &&
    Object.hasOwn(records, DOCX_REVIEW_RECORD_COLLECTION)
  ) {
    const proposals = records[DOCX_REVIEW_RECORD_COLLECTION];
    let layoutMatches = parsed.layout.main === importedLayout.main;
    if (layoutMatches && isRecord(proposals)) {
      for (const entry of Object.values(proposals)) {
        if (!isRecord(entry) || !Array.isArray(entry.ops)) continue;
        for (const op of entry.ops) {
          if (
            isRecord(op) &&
            typeof op.root === 'string' &&
            op.root !== 'main' &&
            parsed.layout[op.root] !== importedLayout[op.root]
          ) {
            layoutMatches = false;
            break;
          }
        }
        if (!layoutMatches) break;
      }
    }
    if (!layoutMatches) {
      const rest = Object.fromEntries(
        Object.entries(records).filter(
          ([k]) => k !== DOCX_REVIEW_RECORD_COLLECTION
        )
      );
      records = Object.keys(rest).length > 0 ? rest : undefined;
    }
  }
  return {
    part: reviewPartPath,
    ...(records ? { records } : {}),
    verified: true,
  };
};

export const mergeReviewRecords = (
  document: DocumentJSON,
  reviewRecords:
    | Readonly<Record<string, Readonly<Record<string, Json>>>>
    | undefined,
  sidecarRecords?: NonNullable<DocumentJSON['records']>
): DocumentJSON => {
  const merged: Record<
    string,
    Readonly<Record<string, Readonly<Record<string, Json>>>>
  > = { ...document.records };
  if (reviewRecords) {
    merged[DOCX_REVIEW_RECORD_COLLECTION] = reviewRecords;
  }
  if (sidecarRecords) {
    for (const [k, v] of Object.entries(sidecarRecords)) {
      merged[k] = v;
    }
  }
  if (Object.keys(merged).length === 0) return document;
  return { ...document, records: merged };
};
