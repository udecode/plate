import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  pointCompare,
  type Range,
} from '../../../core';
import {
  docxLossyContent,
  docxPropertyDropped,
} from '../../internal/diagnostics';
import type { BoundedDocxPackage } from '../../internal/docxPackage';
import type {
  EditorDocumentValue,
  Value,
} from '../../internal/plateAdapter.internal';
import {
  type createDocxNumberingResolver,
  readDocxNumbering,
} from '../../internal/readDocxNumbering';
import type {
  DocxComment,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
} from '../../internal/types';
import type { XmlDocument } from '../../internal/xmlTree';
import { decodeFailure, failed, rootValue } from './importDocxHelpers.internal';
import type {
  DocxImportFailure,
  DocxImportTarget,
} from './importDocxTypes.internal';
import { readPartHyperlinks, type ResolvedDocxParts } from './opcRelationships';
import { readWordStory } from './readWordDocument';
import {
  type findXmlNoteElements,
  isEmptyXmlStory,
  type WordStyleIndex,
  xmlPartHoldsNotes,
} from './wordStyles';
import {
  parseOptionalXml,
  type readCommentRecords,
} from './wordWatermarkAndComments.internal';

export type FootnoteDecodeContext<V extends Value> = Readonly<{
  consumedInventoryByPart: Map<string, Set<number>>;
  diagnostics: DocxDiagnostic[];
  footnoteNotes: ReturnType<typeof findXmlNoteElements>;
  footnotesDoc: XmlDocument | undefined;
  limits: DocxImportLimits;
  numberingDoc: XmlDocument | undefined;
  numberingResolver: ReturnType<typeof createDocxNumberingResolver>;
  parts: ResolvedDocxParts;
  pkg: BoundedDocxPackage;
  referencedFootnotes: ReadonlySet<string>;
  revisionBudget: { count: number; limitHit: boolean };
  styleIndex: WordStyleIndex;
  stylesDoc: XmlDocument | undefined;
  target: DocxImportTarget<V>;
}>;

export type FootnoteDecodeResult =
  | Readonly<{ failure: DocxImportFailure; ok: false }>
  | Readonly<{ nodes: Descendant[]; ok: true }>;

export const decodeFootnoteDefinitions = <V extends Value>(
  ctx: FootnoteDecodeContext<V>
): FootnoteDecodeResult => {
  const {
    consumedInventoryByPart,
    diagnostics,
    footnoteNotes,
    footnotesDoc,
    limits,
    numberingDoc,
    numberingResolver,
    parts,
    pkg,
    referencedFootnotes,
    revisionBudget,
    styleIndex,
    stylesDoc,
    target,
  } = ctx;

  const footnoteDefNodes: Descendant[] = [];

  if (
    target.hasFootnotes &&
    parts.footnotesPart &&
    footnotesDoc &&
    referencedFootnotes.size > 0
  ) {
    const footnoteHyperlinks = readPartHyperlinks(
      pkg.entries,
      parts.footnotesPart
    );
    const footnoteNumbering = readDocxNumbering(footnotesDoc, {
      numbering: numberingDoc,
      styles: stylesDoc,
    });

    for (const note of footnoteNotes) {
      if (!referencedFootnotes.has(note.id)) continue;
      const noteStory = readWordStory(note.element, {
        hyperlinks: footnoteHyperlinks,
        limits,
        numbering: footnoteNumbering,
        part: parts.footnotesPart,
        preserveMentions: target.hasMention,
        preserveTableStyles: target.hasTable,
        preserveWordFields: target.hasWordField,
        resolveListItem: numberingResolver.forProperties,
        revisionBudget,
        styles: styleIndex,
      });

      if (noteStory.consumedInventoryStarts.size > 0) {
        let consumed = consumedInventoryByPart.get(parts.footnotesPart);

        if (!consumed) {
          consumed = new Set();
          consumedInventoryByPart.set(parts.footnotesPart, consumed);
        }
        for (const start of noteStory.consumedInventoryStarts) {
          consumed.add(start);
        }
      }

      const noteLimitError = noteStory.diagnostics.find(
        (diagnostic): diagnostic is DocxErrorDiagnostic =>
          diagnostic.severity === 'error'
      );

      if (noteLimitError) {
        return {
          failure: failed(
            noteLimitError,
            [...diagnostics, ...noteStory.diagnostics].filter(
              (diagnostic) => diagnostic !== noteLimitError
            )
          ),
          ok: false,
        };
      }

      diagnostics.push(...noteStory.diagnostics);
      if (noteStory.revisions.length > 0) {
        diagnostics.push(
          docxLossyContent({
            feature: 'tracked-revision',
            message:
              'Tracked revisions inside DOCX footnotes were flattened into proposed text.',
            part: parts.footnotesPart,
          })
        );
      }
      const noteDropped = new Map<string, { count: number; message: string }>();

      for (const [feature, count] of noteStory.droppedProperties) {
        noteDropped.set(feature, {
          count,
          message: `DOCX ${feature} formatting was omitted.`,
        });
      }
      let noteConsumed = consumedInventoryByPart.get(parts.footnotesPart);

      if (!noteConsumed) {
        noteConsumed = new Set();
        consumedInventoryByPart.set(parts.footnotesPart, noteConsumed);
      }
      const noteDecoded = target.decodeStory(noteStory.blocks, {
        consumedInventoryStarts: noteConsumed,
        diagnostics,
        droppedProperties: noteDropped,
        mode: 'proposed',
        part: parts.footnotesPart,
        revisions: noteStory.revisions,
        selectedRevisionIds: new Set(noteStory.revisions.map((r) => r.id)),
      });

      footnoteDefNodes.push(
        ...target.decodeFootnoteDefinition(
          note.id,
          noteDecoded.nodes,
          diagnostics,
          noteDropped,
          parts.footnotesPart
        )
      );

      for (const [feature, { count, message }] of noteDropped) {
        diagnostics.push(
          docxPropertyDropped({
            count,
            feature,
            message,
            part: parts.footnotesPart,
          })
        );
      }
    }

    const unreferencedNotes = footnoteNotes.filter(
      (note) => !referencedFootnotes.has(note.id)
    );

    if (
      unreferencedNotes.some(
        (note) => !isEmptyXmlStory(note.element, styleIndex.mayParagraphDraw)
      )
    ) {
      diagnostics.push({
        action: 'dropped',
        code: 'unsupported-content',
        feature: 'footnote',
        impact: 'lossy',
        message: 'DOCX footnote content is not mapped into the main document.',
        part: parts.footnotesPart,
        severity: 'warning',
        ...(pkg.xmlRoots.get(parts.footnotesPart)
          ? { sourceLocation: pkg.xmlRoots.get(parts.footnotesPart) }
          : {}),
      });
    }
  } else if (
    target.hasFootnotes &&
    parts.footnotesPart &&
    footnotesDoc &&
    xmlPartHoldsNotes(footnotesDoc, styleIndex.mayParagraphDraw)
  ) {
    diagnostics.push({
      action: 'dropped',
      code: 'unsupported-content',
      feature: 'footnote',
      impact: 'lossy',
      message: 'DOCX footnote content is not mapped into the main document.',
      part: parts.footnotesPart,
      severity: 'warning',
      ...(pkg.xmlRoots.get(parts.footnotesPart)
        ? { sourceLocation: pkg.xmlRoots.get(parts.footnotesPart) }
        : {}),
    });
  }

  return { nodes: footnoteDefNodes, ok: true };
};

export type CommentDecodeContext<V extends Value> = Readonly<{
  comments: ReturnType<typeof readCommentRecords>;
  consumedInventoryByPart: Map<string, Set<number>>;
  diagnostics: DocxDiagnostic[];
  limits: DocxImportLimits;
  numberingDoc: XmlDocument | undefined;
  numberingResolver: ReturnType<typeof createDocxNumberingResolver>;
  parts: ResolvedDocxParts;
  pkg: BoundedDocxPackage;
  resultCommentRanges: ReadonlyMap<string, Range>;
  resultDocument: EditorDocumentValue<V>;
  revisionBudget: { count: number; limitHit: boolean };
  styleIndex: WordStyleIndex;
  stylesDoc: XmlDocument | undefined;
  target: DocxImportTarget<V>;
}>;

export type CommentDecodeResult =
  | Readonly<{ failure: DocxImportFailure; ok: false }>
  | Readonly<{ comments: DocxComment[]; ok: true }>;

export const decodeCommentsAndResolveRanges = <V extends Value>(
  ctx: CommentDecodeContext<V>
): CommentDecodeResult => {
  const {
    comments,
    consumedInventoryByPart,
    diagnostics,
    limits,
    numberingDoc,
    numberingResolver,
    parts,
    pkg,
    resultCommentRanges,
    resultDocument,
    revisionBudget,
    styleIndex,
    stylesDoc,
    target,
  } = ctx;
  const { mainDocumentPart } = parts;

  // Decode comment bodies directly from word/comments.xml via the same story reader.
  const commentBodyById = new Map<string, Value>();

  if (parts.commentsPart && comments.elementsById.size > 0) {
    const commentsDoc = parseOptionalXml(pkg.entries, parts.commentsPart);
    const commentHyperlinks = readPartHyperlinks(
      pkg.entries,
      parts.commentsPart
    );
    const commentNumbering = commentsDoc
      ? readDocxNumbering(commentsDoc, {
          numbering: numberingDoc,
          styles: stylesDoc,
        })
      : new Map();
    const droppedComments = new Map<
      string,
      { count: number; message: string }
    >();

    for (const [id, commentEl] of comments.elementsById) {
      const commentStory = readWordStory(commentEl, {
        hyperlinks: commentHyperlinks,
        limits,
        numbering: commentNumbering,
        part: parts.commentsPart,
        preserveMentions: target.hasMention,
        preserveTableStyles: target.hasTable,
        preserveWordFields: target.hasWordField,
        resolveListItem: numberingResolver.forProperties,
        revisionBudget,
        styles: styleIndex,
      });

      if (commentStory.consumedInventoryStarts.size > 0) {
        let consumed = consumedInventoryByPart.get(parts.commentsPart);

        if (!consumed) {
          consumed = new Set();
          consumedInventoryByPart.set(parts.commentsPart, consumed);
        }
        for (const start of commentStory.consumedInventoryStarts) {
          consumed.add(start);
        }
      }

      diagnostics.push(...commentStory.diagnostics);
      if (commentStory.revisions.length > 0) {
        diagnostics.push(
          docxLossyContent({
            feature: 'tracked-revision',
            message:
              'Tracked revisions inside DOCX comments were flattened into proposed text.',
            part: parts.commentsPart,
          })
        );
      }
      const commentLimitError = commentStory.diagnostics.find(
        (diagnostic): diagnostic is DocxErrorDiagnostic =>
          diagnostic.severity === 'error'
      );

      if (commentLimitError) {
        return {
          failure: failed(
            commentLimitError,
            diagnostics.filter((diagnostic) => diagnostic !== commentLimitError)
          ),
          ok: false,
        };
      }
      for (const [feature, count] of commentStory.droppedProperties) {
        const existing = droppedComments.get(feature);

        droppedComments.set(feature, {
          count: (existing?.count ?? 0) + count,
          message:
            existing?.message ?? `DOCX ${feature} formatting was omitted.`,
        });
      }
      let commentConsumed = consumedInventoryByPart.get(parts.commentsPart);

      if (!commentConsumed) {
        commentConsumed = new Set();
        consumedInventoryByPart.set(parts.commentsPart, commentConsumed);
      }
      const commentDecoded = target.decodeStory(commentStory.blocks, {
        consumedInventoryStarts: commentConsumed,
        diagnostics,
        droppedProperties: droppedComments,
        isCommentsStory: true,
        mode: 'proposed',
        part: parts.commentsPart,
        revisions: commentStory.revisions,
        selectedRevisionIds: new Set(commentStory.revisions.map((r) => r.id)),
      });

      try {
        const fittedComment = target.fitReportedDocument({
          children: rootValue(commentDecoded.nodes, target.defaultBlockType),
        });

        diagnostics.push(...fittedComment.repairs);
        commentBodyById.set(id, fittedComment.document.children);
      } catch (error) {
        return {
          failure: failed(
            decodeFailure(parts.commentsPart, error),
            diagnostics
          ),
          ok: false,
        };
      }
    }

    for (const [feature, { count, message }] of droppedComments) {
      diagnostics.push(
        docxPropertyDropped({
          count,
          feature,
          message,
          part: parts.commentsPart,
        })
      );
    }
  }

  const expandCollapsedCommentPoint = (point: Point): Range | null => {
    const getNodeAt = (
      path: readonly number[],
      root?: string
    ): Descendant | undefined => {
      let current: readonly Descendant[] =
        root &&
        resultDocument.roots &&
        Object.hasOwn(resultDocument.roots, root)
          ? (resultDocument.roots[root] ?? [])
          : resultDocument.children;
      let node: Descendant | undefined;

      for (const index of path) {
        node = current[index];
        if (!node) return undefined;
        if (isElementNode(node)) {
          current = node.children;
        }
      }

      return node;
    };
    const snapTextLeaf = (
      path: Path,
      offset: number,
      root?: string
    ): Range | null => {
      const node = getNodeAt(path, root);

      if (!node || !isTextNode(node) || node.text.length === 0) {
        return null;
      }
      const { text } = node;
      const clamped = Math.max(0, Math.min(offset, text.length));
      const probe =
        clamped < text.length && /\S/.test(text[clamped])
          ? clamped
          : clamped > 0 && /\S/.test(text[clamped - 1])
            ? clamped - 1
            : -1;

      if (probe >= 0) {
        let start = probe;
        let end = probe + 1;

        while (start > 0 && /\S/.test(text[start - 1])) start -= 1;
        while (end < text.length && /\S/.test(text[end])) end += 1;

        return {
          anchor: { offset: start, path, ...(root ? { root } : {}) },
          focus: { offset: end, path, ...(root ? { root } : {}) },
        };
      }
      const start = clamped < text.length ? clamped : clamped - 1;

      return {
        anchor: { offset: start, path, ...(root ? { root } : {}) },
        focus: { offset: start + 1, path, ...(root ? { root } : {}) },
      };
    };

    const pointRoot = point.root;
    const direct = snapTextLeaf(point.path, point.offset, pointRoot);

    if (direct) return direct;
    if (point.path.length < 2) return null;
    const parentPath = point.path.slice(0, -1);
    const parent = getNodeAt(parentPath, pointRoot);

    if (!parent || !isElementNode(parent)) return null;
    const startIdx = point.path.at(-1) ?? 0;

    for (let dist = 1; dist < parent.children.length; dist += 1) {
      for (const idx of [startIdx - dist, startIdx + dist]) {
        if (idx < 0 || idx >= parent.children.length) continue;
        const child = parent.children[idx];

        if (isTextNode(child) && child.text.length > 0) {
          return snapTextLeaf(
            [...parentPath, idx],
            idx < startIdx ? child.text.length : 0,
            pointRoot
          );
        }
      }
    }

    return null;
  };

  const importedComments = [...comments.metadataById.values()].map(
    (metadata) => {
      const rawRange = resultCommentRanges.get(metadata.id);
      const resolvedRange =
        rawRange && pointCompare(rawRange.anchor, rawRange.focus) < 0
          ? rawRange
          : rawRange && pointCompare(rawRange.anchor, rawRange.focus) === 0
            ? expandCollapsedCommentPoint(rawRange.anchor)
            : null;
      const commentTarget: Readonly<{ range: Range }> | null = resolvedRange
        ? { range: resolvedRange }
        : null;

      if (!commentTarget) {
        diagnostics.push(
          docxLossyContent({
            feature: 'comment-range',
            message: `Comment ${metadata.id} has no complete imported range.`,
            part: mainDocumentPart,
            sourceId: metadata.id,
          })
        );
      }

      return Object.freeze({
        ...metadata,
        body:
          commentBodyById.get(metadata.id) ??
          ([
            { children: [{ text: '' }], type: target.defaultBlockType },
          ] as Value),
        target: commentTarget,
      });
    }
  );

  return { comments: importedComments, ok: true };
};
