import type { Descendant, DocumentValue } from '../core';
import type {
  HtmlAuthoredProjectionDiagnostic,
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlErrorDiagnostic,
  HtmlModelLocation,
  HtmlParseLimits,
  HtmlSerializeResult,
  HtmlSliceParseResult,
  HtmlSourceLocation,
  HtmlWarningDiagnostic,
} from '../core/api-html';

export type {
  HtmlAuthoredProjectionDiagnostic,
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlErrorDiagnostic,
  HtmlModelLocation,
  HtmlParseLimits,
  HtmlSerializeResult,
  HtmlSliceParseResult,
  HtmlSourceLocation,
  HtmlWarningDiagnostic,
};

/** Options for standalone HTML parsing via `parseHtml`. */
export type HtmlParseOptions = Readonly<{
  collapseWhitespace?: boolean;
  limits?: Partial<HtmlParseLimits>;
  lossPolicy?: 'allow' | 'reject';
  plugins?: readonly unknown[];
  schema?: unknown;
}>;

/** Options for standalone HTML serialization via `serializeHtml`. */
export type HtmlSerializeOptions = Readonly<{
  lossPolicy?: 'allow' | 'reject';
  plugins?: readonly unknown[];
  projection?: 'accepted' | 'proposed';
  schema?: unknown;
}>;

/** HTML parsing options accepted by the editor HTML plugin API. */
export type HtmlEditorParseOptions = Omit<
  HtmlParseOptions,
  'plugins' | 'schema'
>;

/** Options controlling document source, projection, and loss policy for HTML serialization. */
export type HtmlEditorSerializeOptions = Readonly<{
  document?: DocumentValue;
  lossPolicy?: 'allow' | 'reject';
  projection?: 'accepted' | 'proposed';
}>;

/** Public HTML parsing and serialization API exposed by `HtmlPlugin`. */
export type HtmlApi = Readonly<{
  deserialize: (html: string) => Descendant[];
  parse: (
    source: string,
    options?: HtmlEditorParseOptions
  ) => HtmlDocumentParseResult;
  parseDocument: (
    source: string,
    options?: HtmlEditorParseOptions
  ) => HtmlDocumentParseResult;
  parseSlice: (
    source: string,
    options?: HtmlEditorParseOptions
  ) => HtmlSliceParseResult;
  serialize: (
    sourceOrOptions?:
      | DocumentValue
      | HtmlEditorSerializeOptions
      | readonly Descendant[]
  ) => HtmlSerializeResult;
}>;
