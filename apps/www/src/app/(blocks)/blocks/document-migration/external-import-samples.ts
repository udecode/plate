import type { ExternalDocumentFormat } from 'platejs/migrations';

import {
  blockNoteBlocks,
  blockNoteLossyBlocks,
  editorJsBlocks,
  editorJsLossyBlocks,
  quillLossyOps,
  quillOps,
} from './samples-block-lists';
import {
  lexicalBlocks,
  lexicalLossyBlocks,
  lexicalNode,
  slateBlocks,
  slateLossyBlocks,
} from './samples-node-trees';
import {
  pmNode,
  proseMirrorBlocks,
  proseMirrorLossyBlocks,
  tiptapBlocks,
  tiptapLossyBlocks,
} from './samples-prosemirror';

export type SampleVariant = 'clean' | 'lossy';

export const EXTERNAL_FORMATS = [
  { format: 'tiptap', label: 'Tiptap' },
  { format: 'prosemirror', label: 'ProseMirror' },
  { format: 'lexical', label: 'Lexical' },
  { format: 'blocknote', label: 'BlockNote' },
  { format: 'quill', label: 'Quill Delta' },
  { format: 'editorjs', label: 'Editor.js' },
  { format: 'slate', label: 'Slate' },
] as const satisfies ReadonlyArray<{
  format: ExternalDocumentFormat;
  label: string;
}>;

export const formatLabel = (format: ExternalDocumentFormat) =>
  EXTERNAL_FORMATS.find((entry) => entry.format === format)?.label ?? format;

const SAMPLE_DOCUMENTS: Record<
  ExternalDocumentFormat,
  (variant: SampleVariant) => unknown
> = {
  blocknote: (variant) =>
    variant === 'lossy'
      ? [...blockNoteBlocks, ...blockNoteLossyBlocks]
      : blockNoteBlocks,
  editorjs: (variant) => ({
    time: 1_768_471_200_000,
    version: '2.30.7',
    blocks:
      variant === 'lossy'
        ? [...editorJsBlocks, ...editorJsLossyBlocks]
        : editorJsBlocks,
  }),
  lexical: (variant) => ({
    root: lexicalNode(
      'root',
      variant === 'lossy'
        ? [...lexicalBlocks, ...lexicalLossyBlocks]
        : lexicalBlocks
    ),
  }),
  prosemirror: (variant) =>
    pmNode(
      'doc',
      variant === 'lossy'
        ? [...proseMirrorBlocks, ...proseMirrorLossyBlocks]
        : proseMirrorBlocks
    ),
  quill: (variant) => ({
    ops: variant === 'lossy' ? [...quillOps, ...quillLossyOps] : quillOps,
  }),
  slate: (variant) =>
    variant === 'lossy' ? [...slateBlocks, ...slateLossyBlocks] : slateBlocks,
  tiptap: (variant) =>
    pmNode(
      'doc',
      variant === 'lossy'
        ? [...tiptapBlocks, ...tiptapLossyBlocks]
        : tiptapBlocks
    ),
};

/** The JSON a real export of each editor would hold, ready to edit in place. */
export const sampleJson = (
  format: ExternalDocumentFormat,
  variant: SampleVariant
) => JSON.stringify(SAMPLE_DOCUMENTS[format](variant), null, 2);
