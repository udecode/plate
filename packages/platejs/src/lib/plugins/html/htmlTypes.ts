import type {
  ContentSlice,
  EditorDocumentValue,
  EditorSchemaValidationDiagnostic,
  InternalEditorSchemaApi,
  AuthoredProjectionDiagnostic,
  RootKey,
  RuntimePluginReference,
  Value,
} from '../../../facade';
import type { EditorApplicationSchema } from '../../editor/editorApplicationSchema';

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
      /** The source attribute a parse loss names. */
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

type HtmlSchemaRepairCode = ReturnType<
  InternalEditorSchemaApi['fitDocumentWithReport']
>['repairs'][number]['code'];

type HtmlPolicyDiagnostic<T extends object> =
  | Readonly<T & { severity: 'error' }>
  | Readonly<T & { severity: 'warning' }>;

/** Structured warning or error reported while parsing or serializing HTML. */
export type HtmlDiagnostic =
  | AuthoredProjectionDiagnostic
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
        schema: EditorSchemaValidationDiagnostic;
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
        repair: HtmlSchemaRepairCode;
      }>)
  | (HtmlDiagnosticContext &
      HtmlPolicyDiagnostic<{
        /**
         * `unwrapped` when a link lost its destination and kept its label,
         * which warns under every policy; `removed` otherwise.
         */
        action: 'removed' | 'unwrapped';
        code: 'html-unsafe-content';
        /** Whether the mandatory removal also dropped visible content. */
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
export type HtmlDocumentParseResult<V extends Value = Value> =
  | Readonly<{
      diagnostics: readonly HtmlWarningDiagnostic[];
      document: EditorDocumentValue<V>;
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>;

export type HtmlSliceParseResult<V extends Value = Value> =
  | Readonly<{
      diagnostics: readonly HtmlWarningDiagnostic[];
      ok: true;
      slice: ContentSlice<V>;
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
  plugins: readonly RuntimePluginReference[];
  schema?: EditorApplicationSchema;
}>;

/** Options for standalone HTML serialization via `serializeHtml`. */
export type HtmlSerializeOptions = Readonly<{
  lossPolicy?: 'allow' | 'reject';
  plugins: readonly RuntimePluginReference[];
  /**
   * Version of an authored document to export. `accepted` drops pending changes
   * and `proposed` applies them as plain content. Either choice adds an
   * `authored-lossy-projection` warning while changes are pending. Required
   * when pending changes exist; omitting it then throws a `TypeError`. A
   * document with no pending changes serializes as-is when `projection` is
   * omitted. Any other value throws a `TypeError`.
   */
  projection?: 'accepted' | 'proposed';
  schema?: EditorApplicationSchema;
}>;

export type HtmlEditorParseOptions = Omit<
  HtmlParseOptions,
  'plugins' | 'schema'
>;

export type HtmlEditorSerializeOptions<V extends Value = Value> = Readonly<{
  document?: EditorDocumentValue<V>;
  lossPolicy?: 'allow' | 'reject';
  /**
   * Version of an authored document to export. `accepted` drops pending changes
   * and `proposed` applies them as plain content. Either choice adds an
   * `authored-lossy-projection` warning while changes are pending. Required
   * when pending changes exist; omitting it then throws a `TypeError`. A
   * document with no pending changes serializes as-is when `projection` is
   * omitted. Any other value throws a `TypeError`.
   */
  projection?: 'accepted' | 'proposed';
}>;

export type HtmlApi<V extends Value = Value> = Readonly<{
  parse: (
    source: string,
    options?: HtmlEditorParseOptions
  ) => HtmlDocumentParseResult<V>;
  parseSlice: (
    source: string,
    options?: HtmlEditorParseOptions
  ) => HtmlSliceParseResult<V>;
  serialize: (options?: HtmlEditorSerializeOptions<V>) => HtmlSerializeResult;
}>;
