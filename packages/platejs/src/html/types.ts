import type { DocumentJSON, NodeJSON, Slice } from '../core';

export type HtmlSourceLocation =
  | Readonly<{
      endCodeUnit: number;
      excerpt?: string;
      kind: 'source';
      startCodeUnit: number;
      tag?: string;
    }>
  | Readonly<{
      attribute?: string;
      kind: 'tree';
      path: readonly number[];
      tag?: string;
    }>;

export type HtmlModelLocation = Readonly<{
  path: readonly number[];
  property?: string;
  root: string;
}>;

/** Resource bounds enforced while parsing HTML input. */
export type HtmlParseLimits = Readonly<{
  maxBytes: number;
  maxDepth: number;
  maxNodes: number;
}>;

/** Structured warning, info, or error entry emitted during HTML parsing or serialization. */
export type HtmlDiagnostic = Readonly<{
  action?: 'dropped' | 'removed' | 'replaced' | 'unwrapped';
  actual?: number;
  code: string;
  count?: number;
  impact?: 'lossless' | 'lossy' | 'none';
  key?: string;
  kind?: 'attribute' | 'element' | 'style' | 'text' | 'url' | (string & {});
  limit?: keyof HtmlParseLimits;
  maximum?: number;
  message: string;
  model?: HtmlModelLocation;
  owner?: string;
  parserCode?: string;
  phase?: 'parse' | 'serialize';
  reason?: string;
  root?: string;
  severity: 'error' | 'info' | 'warning';
  source?: HtmlSourceLocation;
}>;

export type HtmlErrorDiagnostic = HtmlDiagnostic &
  Readonly<{ severity: 'error' }>;

export type HtmlWarningDiagnostic = HtmlDiagnostic &
  Readonly<{ severity: 'warning' }>;

/** Result of parsing an HTML string into a full Plate document. */
export type HtmlDocumentParseResult =
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>
  | Readonly<{
      diagnostics: readonly HtmlWarningDiagnostic[];
      document: DocumentJSON;
      ok: true;
    }>;

/** Result of parsing an HTML fragment into a Plate document slice. */
export type HtmlSliceParseResult =
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>
  | Readonly<{
      diagnostics: readonly HtmlWarningDiagnostic[];
      ok: true;
      slice: Slice;
    }>;

/** Result of serializing a Plate document or nodes into an HTML string. */
export type HtmlSerializeResult =
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>
  | Readonly<{
      data: string;
      diagnostics: readonly HtmlWarningDiagnostic[];
      ok: true;
    }>;

/** Options for HTML parsing via `parseHtml`. */
export type HtmlParseOptions = Readonly<{
  collapseWhitespace?: boolean;
  limits?: Partial<HtmlParseLimits>;
  lossPolicy?: 'allow' | 'reject';
  plugins?: readonly unknown[];
  schema?: unknown;
  slice?: boolean;
}>;

/** Options for HTML serialization via `serializeHtml`. */
export type HtmlSerializeOptions = Readonly<{
  document?: DocumentJSON | readonly NodeJSON[];
  includeEditorAttrs?: boolean;
  lossPolicy?: 'allow' | 'reject';
  plugins?: readonly unknown[];
  projection?: 'accepted' | 'proposed';
  schema?: unknown;
}>;
