import type { EditorDocumentValue } from './editor';

/** UTF-16 code-unit source offset range `[startOffset, endOffset)`. */
export type TextSourceSpan = Readonly<{
  endOffset: number;
  startOffset: number;
}>;

/**
 * Whether a parsed source block is semantically lossless (`'exact'`) or
 * overlapped lossy diagnostics such as dropped unsupported syntax (`'lossy'`).
 */
export type SpanFidelity = 'exact' | 'lossy';

/** Source-span attribution for one top-level parsed block before ID rebinding. */
export type ParsedBlockSpan = Readonly<{
  blockIndex: number;
  /** SHA-256 hex digest of this block's canonical encoded text representation. */
  encodedHash: string;
  endOffset: number;
  /** Optional explicit block ID parsed from syntax (for example Obsidian trailing ` ^id`). */
  explicitBlockId?: string;
  fidelity: SpanFidelity;
  /** Atomic top-level syntax unit span end offset (equals `endOffset` for 1:1 blocks). */
  groupEndOffset: number;
  /** Atomic top-level syntax unit span start offset (equals `startOffset` for 1:1 blocks). */
  groupStartOffset: number;
  /** SHA-256 hex digest of the raw source bytes in `[startOffset, endOffset)`. */
  rawHash: string;
  startOffset: number;
}>;

/** Bound block-ID-to-source-span entry stored in a rebuildable `BlockIdSpanMap`. */
export type BlockSpanEntry = Readonly<{
  blockId: string;
  blockIndex: number;
  encodedHash: string;
  endOffset: number;
  explicitBlockId?: string;
  fidelity: SpanFidelity;
  groupEndOffset: number;
  groupStartOffset: number;
  rawHash: string;
  startOffset: number;
}>;

/** Rebuildable sidecar mapping canonical element `id` -> source UTF-16 span. */
export type BlockIdSpanMap = Readonly<Record<string, BlockSpanEntry>>;

/** Result returned by `WorkspaceDocumentCodec.parseWithSpans`. */
export type WorkspaceCodecParseResult =
  | Readonly<{
      blockSpans: readonly ParsedBlockSpan[];
      document: EditorDocumentValue;
      frontmatterSpan?: TextSourceSpan;
      ok: true;
      rawLineEnding: '\n' | '\r\n';
    }>
  | Readonly<{
      message: string;
      ok: false;
    }>;

/** Result returned by `WorkspaceDocumentCodec.serializeFresh` and `serializePreservingSpans`. */
export type WorkspaceCodecSerializeResult =
  | Readonly<{
      blockSpans: readonly ParsedBlockSpan[];
      fellBackToFresh: boolean;
      frontmatterSpan?: TextSourceSpan;
      ok: true;
      preservedSpanCount: number;
      rewrittenSpanCount: number;
      text: string;
    }>
  | Readonly<{
      message: string;
      ok: false;
    }>;

/** Input for span-preserving serialization in `WorkspaceDocumentCodec`. */
export type WorkspaceCodecSerializeSpansInput = Readonly<{
  baseDoc: EditorDocumentValue;
  baseSpans: BlockIdSpanMap;
  baseText: string;
  nextDoc: EditorDocumentValue;
}>;

/**
 * Neutral text-document codec contract bridging plain files on disk (such as
 * Markdown) to the 3-way workspace filesystem bridge.
 */
export type WorkspaceDocumentCodec = Readonly<{
  parseWithSpans: (source: string) => WorkspaceCodecParseResult;
  serializeFresh: (
    document: EditorDocumentValue
  ) => WorkspaceCodecSerializeResult;
  serializePreservingSpans: (
    input: WorkspaceCodecSerializeSpansInput
  ) => WorkspaceCodecSerializeResult;
}>;
