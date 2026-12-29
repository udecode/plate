import type { Descendant, DocumentValue } from '../core';
import type {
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
  document?: DocumentValue | readonly Descendant[];
  includeEditorAttrs?: boolean;
  lossPolicy?: 'allow' | 'reject';
  plugins?: readonly unknown[];
  projection?: 'accepted' | 'proposed';
  schema?: unknown;
}>;

export type HtmlApi = Readonly<{
  deserialize: (html: string) => Descendant[];
  parse: (
    source: string,
    options?: HtmlParseOptions
  ) => HtmlDocumentParseResult;
  parseDocument: (
    source: string,
    options?: HtmlParseOptions
  ) => HtmlDocumentParseResult;
  parseSlice: (
    source: string,
    options?: HtmlParseOptions
  ) => HtmlSliceParseResult;
  serialize: (
    sourceOrOptions?:
      | DocumentValue
      | HtmlSerializeOptions
      | readonly Descendant[]
  ) => HtmlSerializeResult;
}>;
