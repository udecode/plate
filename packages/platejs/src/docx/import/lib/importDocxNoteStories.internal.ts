import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  pointCompare,
  type Range,
} from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import type {
  EditorDocumentValue,
  Value,
} from '../../internal/plateAdapter.internal';
import { readDocxNumbering } from '../../internal/readDocxNumbering';
import type { DocxComment } from '../../internal/types';
import type { XmlDocument } from '../../internal/xmlTree';
import { decodeFailure, failed, rootValue } from './importDocxHelpers.internal';
import { pushUnmappedPartWarning } from './importDocxPageLayout.internal';
import {
  decodeSecondaryWordStory,
  type DocxPackageDecodeContext,
  emitDroppedProperties,
} from './importDocxSecondaryStory.internal';
import type { DocxImportFailure } from './importDocxTypes.internal';
import { readPartHyperlinks } from './opcRelationships';
import {
  parseOptionalXml,
  type readCommentRecords,
} from './wordWatermarkAndComments.internal';
import {
  type findXmlNoteElements,
  isEmptyXmlStory,
  xmlPartHoldsNotes,
} from './wordXmlNotes.internal';

export type FootnoteDecodeResult =
  | Readonly<{ failure: DocxImportFailure; ok: false }>
  | Readonly<{ nodes: Descendant[]; ok: true }>;

export type CommentDecodeResult =
  | Readonly<{ failure: DocxImportFailure; ok: false }>
  | Readonly<{ comments: DocxComment[]; ok: true }>;

export const decodeFootnoteDefinitions = <V extends Value>(
  pkgCtx: DocxPackageDecodeContext<V>,
  options: Readonly<{
    footnoteNotes: ReturnType<typeof findXmlNoteElements>;
    footnotesDoc: XmlDocument | undefined;
    referencedFootnotes: ReadonlySet<string>;
  }>
): FootnoteDecodeResult => {
  const {
    diagnostics,
    numberingDoc,
    parts,
    pkg,
    styleIndex,
    stylesDoc,
    target,
  } = pkgCtx;
  const { footnoteNotes, footnotesDoc, referencedFootnotes } = options;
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
      const storyResult = decodeSecondaryWordStory(pkgCtx, {
        element: note.element,
        flattenedRevisionMessage:
          'Tracked revisions inside DOCX footnotes were flattened into proposed text.',
        hyperlinks: footnoteHyperlinks,
        numbering: footnoteNumbering,
        part: parts.footnotesPart,
      });

      if (!storyResult.ok) return storyResult;

      footnoteDefNodes.push(
        ...target.decodeFootnoteDefinition(
          note.id,
          storyResult.decoded.nodes,
          diagnostics,
          storyResult.droppedProperties,
          parts.footnotesPart
        )
      );
      emitDroppedProperties(
        diagnostics,
        storyResult.droppedProperties,
        parts.footnotesPart
      );
    }

    if (
      footnoteNotes.some(
        (note) =>
          !referencedFootnotes.has(note.id) &&
          !isEmptyXmlStory(note.element, styleIndex.mayParagraphDraw)
      )
    ) {
      pushUnmappedPartWarning(
        pkg,
        diagnostics,
        parts.footnotesPart,
        'footnote'
      );
    }
  } else if (
    target.hasFootnotes &&
    parts.footnotesPart &&
    footnotesDoc &&
    xmlPartHoldsNotes(footnotesDoc, styleIndex.mayParagraphDraw)
  ) {
    pushUnmappedPartWarning(pkg, diagnostics, parts.footnotesPart, 'footnote');
  }

  return { nodes: footnoteDefNodes, ok: true };
};

const expandCollapsedCommentPoint = <V extends Value>(
  resultDocument: EditorDocumentValue<V>,
  point: Point
): Range | null => {
  const getNodeAt = (
    path: readonly number[],
    root?: string
  ): Descendant | undefined => {
    let current: readonly Descendant[] =
      root && resultDocument.roots && Object.hasOwn(resultDocument.roots, root)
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

export const decodeCommentsAndResolveRanges = <V extends Value>(
  pkgCtx: DocxPackageDecodeContext<V>,
  options: Readonly<{
    comments: ReturnType<typeof readCommentRecords>;
    resultCommentRanges: ReadonlyMap<string, Range>;
    resultDocument: EditorDocumentValue<V>;
  }>
): CommentDecodeResult => {
  const { diagnostics, numberingDoc, parts, pkg, stylesDoc, target } = pkgCtx;
  const { comments, resultCommentRanges, resultDocument } = options;
  const { mainDocumentPart } = parts;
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
      const storyResult = decodeSecondaryWordStory(pkgCtx, {
        droppedProperties: droppedComments,
        element: commentEl,
        flattenedRevisionMessage:
          'Tracked revisions inside DOCX comments were flattened into proposed text.',
        hyperlinks: commentHyperlinks,
        isCommentsStory: true,
        numbering: commentNumbering,
        part: parts.commentsPart,
      });

      if (!storyResult.ok) return storyResult;

      try {
        const fittedComment = target.fitReportedDocument({
          children: rootValue(
            storyResult.decoded.nodes,
            target.defaultBlockType
          ),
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

    emitDroppedProperties(diagnostics, droppedComments, parts.commentsPart);
  }

  const importedComments = [...comments.metadataById.values()].map(
    (metadata) => {
      const rawRange = resultCommentRanges.get(metadata.id);
      const resolvedRange =
        rawRange && pointCompare(rawRange.anchor, rawRange.focus) < 0
          ? rawRange
          : rawRange && pointCompare(rawRange.anchor, rawRange.focus) === 0
            ? expandCollapsedCommentPoint(resultDocument, rawRange.anchor)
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
