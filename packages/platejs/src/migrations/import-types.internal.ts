import type { EditorSchema } from '../core/schema';
import type { ElementNode } from '../core/types';
import type { Descendant, DocumentValue } from './detached.internal';

/** Supported external rich-text JSON document formats. */
export type ExternalDocumentFormat =
  | 'blocknote'
  | 'editorjs'
  | 'lexical'
  | 'prosemirror'
  | 'quill'
  | 'slate'
  | 'tiptap';

/** Policy governing whether lossy import diagnostics abort conversion. */
export type ImportLossPolicy = 'allow' | 'reject';

/** Structured diagnostic code emitted during external document import. */
export type ImportDiagnosticCode =
  | 'custom-mark'
  | 'custom-node'
  | 'dropped-mark'
  | 'dropped-property'
  | 'fallback-block'
  | 'limit-exceeded'
  | 'malformed-text'
  | 'schema-repair'
  | 'unsafe-url'
  | 'unsupported-node';

/** Located diagnostic reporting lossy conversion, safety stripping, or limits. */
export type ImportDiagnostic = Readonly<{
  code: ImportDiagnosticCode;
  impact: 'lossless' | 'lossy';
  message: string;
  path: string;
  sourceType: string;
}>;

/** Context supplied to a `customNodes` mapper during external import. */
export type ExternalNodeContext = Readonly<{
  convertChildren: (nodes: readonly unknown[]) => readonly Descendant[];
  path: string;
  warn: (entry: Omit<ImportDiagnostic, 'path'>) => void;
}>;

/** Custom node mapper. Return node(s) to replace, `null` to omit, or `undefined` to run built-in handling. */
export type ExternalNodeMapper = (
  node: Readonly<Record<string, unknown>>,
  ctx: ExternalNodeContext
) => Descendant | readonly Descendant[] | null | undefined;

/** Custom mark mapper. Return mark fields to apply, `null` to omit, or `undefined` to run built-in handling. */
export type ExternalMarkMapper = (
  mark: Readonly<Record<string, unknown>>,
  ctx: Readonly<{
    readonly path: string;
    readonly warn: (entry: Omit<ImportDiagnostic, 'path'>) => void;
  }>
) => Readonly<Record<string, unknown>> | null | undefined;

/** Options configuring external JSON document import, safety bounds, and custom mappers. */
export type ImportExternalDocumentOptions = Readonly<{
  allowedSchemes?: readonly string[];
  customMarks?: Readonly<Record<string, ExternalMarkMapper>>;
  customNodes?: Readonly<Record<string, ExternalNodeMapper>>;
  lossPolicy?: ImportLossPolicy;
  maxDepth?: number;
  maxNodes?: number;
  origin?: string;
  schema?: EditorSchema;
}>;

/** Discriminated result returned by all external JSON document importers. */
export type ImportExternalDocumentResult =
  | Readonly<{
      diagnostics: readonly ImportDiagnostic[];
      document: DocumentValue;
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly ImportDiagnostic[];
      ok: false;
    }>;

export type Fields = Record<string, unknown>;
export type ImportMetaTuple = readonly [
  path: string,
  sourceType: string,
  keyMap?: Readonly<Record<string, string>>,
];
export type ListBlockProps = Readonly<{
  checked?: boolean;
  indent?: number;
  listStart?: number;
  listType?: string;
}>;
export type ListItemProps = Readonly<{
  checked?: boolean;
  indent: number;
  listStart?: number;
  listType: string;
}>;
export type EmitListItemOptions = Readonly<{
  emptyBlock?: () => ElementNode;
  paragraphKeyMap?: Readonly<Record<string, string>>;
  paragraphProps?: Readonly<Fields>;
}>;

export interface ImportState {
  readonly markMap?: Readonly<Record<string, string>>;
  depth: number;
  readonly diagnostics: ImportDiagnostic[];
  hasLossy: boolean;
  readonly idCounters: Map<string, number>;
  readonly inlineNodes: WeakSet<object>;
  readonly maxDepth: number;
  readonly maxNodes: number;
  nextId: number;
  nodeCount: number;
  readonly options: ImportExternalDocumentOptions | undefined;
  readonly urlCache: Map<string, string>;
  readonly usedIds: Set<string>;
}
