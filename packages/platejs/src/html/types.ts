import type { ContentSlice, Descendant, DocumentValue, RootKey } from '../core';

/** Resource limits enforced when parsing HTML into Plate documents or slices. */
export type HtmlParseLimits = Readonly<{
  maxBytes: number;
  maxDepth: number;
  maxNodes: number;
}>;

/** Source offset or tree path describing where an HTML diagnostic originated. */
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

/** Plate model path, root, or property linked to an HTML diagnostic. */
export type HtmlModelLocation = Readonly<{
  path?: readonly number[];
  property?: string;
  root?: RootKey;
}>;

type HtmlDiagnosticContext = Readonly<{
  model?: HtmlModelLocation;
  source?: HtmlSourceLocation;
}>;

type HtmlPolicyDiagnostic<T extends object> =
  | Readonly<T & { severity: 'error' }>
  | Readonly<T & { severity: 'info' }>
  | Readonly<T & { severity: 'warning' }>;

/** Authored projection diagnostic included in HTML conversion diagnostics. */
export type HtmlAuthoredProjectionDiagnostic =
  | Readonly<{
      code: 'authored-lossy-projection';
      message: string;
      severity: 'warning';
    }>
  | Readonly<{
      code: 'authored-uncorrected';
      message: string;
      path: readonly number[];
      severity: 'warning';
      type: string | null;
    }>;

/** Structured warning or error reported while parsing or serializing HTML. */
export type HtmlDiagnostic =
  | HtmlAuthoredProjectionDiagnostic
  | (HtmlDiagnosticContext &
      Readonly<{
        code: 'html-invalid-source';
        message: string;
        reason: 'parser-failure';
        severity: 'error';
      }>)
  | (HtmlDiagnosticContext &
      Readonly<{
        code: 'html-parser-recovery';
        impact: 'lossless';
        message: string;
        parserCode: string;
        severity: 'warning';
      }>)
  | (HtmlDiagnosticContext &
      Readonly<{
        actual: number;
        code: 'html-limit-exceeded';
        limit: keyof HtmlParseLimits;
        maximum: number;
        message: string;
        severity: 'error';
      }>)
  | Readonly<{
      code: 'html-multiple-editor-roots';
      count: number;
      message: string;
      severity: 'error';
    }>
  | (HtmlDiagnosticContext &
      Readonly<{
        code: 'html-schema-invalid';
        message: string;
        schema?: unknown;
        severity: 'error';
      }>)
  | (HtmlDiagnosticContext &
      HtmlPolicyDiagnostic<{
        action: 'dropped' | 'replaced' | 'unwrapped';
        code: 'html-schema-repair';
        impact: 'lossless' | 'lossy';
        inputs: readonly HtmlModelLocation[];
        message: string;
        outputs: readonly HtmlModelLocation[];
        owner: 'document' | 'grammar' | 'property' | 'representation';
        repair: string;
      }>)
  | (HtmlDiagnosticContext &
      HtmlPolicyDiagnostic<{
        action: 'removed' | 'unwrapped';
        code: 'html-unsafe-content';
        impact: 'lossless' | 'lossy';
        kind: 'attribute' | 'element' | 'style' | 'url';
        message: string;
      }>)
  | (HtmlDiagnosticContext &
      HtmlPolicyDiagnostic<{
        action: 'dropped' | 'replaced' | 'unwrapped';
        code: 'html-unsupported-content';
        impact: 'lossy';
        kind: 'attribute' | 'element' | 'style';
        message: string;
        owner: string;
        phase: 'parse' | 'serialize';
      }>)
  | Readonly<{
      code: 'html-unsupported-metadata';
      impact: 'lossy';
      key: string;
      message: string;
      severity: 'warning';
    }>
  | Readonly<{
      code: 'html-unsupported-root';
      impact: 'lossy';
      message: string;
      root: RootKey;
      severity: 'warning';
    }>;

/** Non-fatal HTML conversion diagnostic. */
export type HtmlWarningDiagnostic = Extract<
  HtmlDiagnostic,
  { severity: 'warning' }
>;

/** Fatal HTML conversion diagnostic returned when `ok` is `false`. */
export type HtmlErrorDiagnostic = Extract<
  HtmlDiagnostic,
  { severity: 'error' }
>;

/** Result returned by `parseHtml` and `editor.api.html.parse`. */
export type HtmlDocumentParseResult<V = readonly Descendant[]> =
  | Readonly<{
      diagnostics: readonly HtmlWarningDiagnostic[];
      document: DocumentValue & Readonly<{ children: V }>;
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>;

/** Result returned by `editor.api.html.parseSlice`. */
export type HtmlSliceParseResult =
  | Readonly<{
      diagnostics: readonly HtmlWarningDiagnostic[];
      ok: true;
      slice: ContentSlice;
    }>
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>;

/** Result returned by `serializeHtml` and `editor.api.html.serialize`. */
export type HtmlSerializeResult =
  | Readonly<{
      data: string;
      diagnostics: readonly HtmlWarningDiagnostic[];
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>;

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
