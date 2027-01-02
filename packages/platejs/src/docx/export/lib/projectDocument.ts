import type { DocumentJSON, Editor, Json } from '../../../core';
import { projectRecords } from '../../../core/projection';
import { compileDocxTarget } from '../../internal/docxCodec';
import {
  DOCX_REVIEW_RECORD_COLLECTION,
  type DocxComment,
} from '../../internal/types';
import type { DocxExportOptions } from './exportDocx';
import { projectExportDocument } from './reviewExport';

/**
 * The document that `exportDocx` writes for an editor, as JSON, with the comments on the words in it. Use it to put the
 * blocks in another order before the export. With `review`, its suggestions are in the `review-proposals` records.
 */
export function projectDocxDocument(
  editor: Editor,
  {
    comments,
    projection,
  }: Readonly<{
    comments?: readonly DocxComment[];
    projection: DocxExportOptions['projection'];
  }>
): Readonly<{ comments: readonly DocxComment[]; document: DocumentJSON }> {
  const projected = projectExportDocument(
    editor,
    compileDocxTarget(editor.plugins),
    projection,
    true,
    comments
  );
  const document = projectRecords(editor, projected);
  if (projected.proposals.length === 0) {
    return { comments: projected.comments, document };
  }
  const proposals = Object.fromEntries(
    projected.proposals.map((proposal, order) => [
      proposal.id,
      { ...proposal, order },
    ])
  ) as unknown as Readonly<Record<string, Readonly<Record<string, Json>>>>;
  return {
    comments: projected.comments,
    document: {
      ...document,
      records: {
        ...document.records,
        [DOCX_REVIEW_RECORD_COLLECTION]: proposals,
      },
    },
  };
}
