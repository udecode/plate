import type { Editor } from './editor-types';
import { EditorHtmlApiPort, type EditorHtmlPortApi } from './ports';
import type { ContentSlice, RootKey } from './tree';
import type { Descendant, DocumentValue } from './types';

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

type HtmlAuthoredProjectionDiagnostic =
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
      HtmlPolicyDiagnostic<{
        code: 'html-malformed-text';
        impact: 'lossy';
        message: string;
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

type HtmlResult<T extends object> =
  | Readonly<T & { diagnostics: readonly HtmlWarningDiagnostic[]; ok: true }>
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>;

/** Result returned by `parseHtml` in document mode. */
export type HtmlDocumentParseResult<V = readonly Descendant[]> = HtmlResult<{
  document: DocumentValue & Readonly<{ children: V }>;
}>;

/** Result returned by `parseHtml` in slice mode. */
export type HtmlSliceParseResult = HtmlResult<{ slice: ContentSlice }>;

/** Result returned by `serializeHtml`. */
export type HtmlSerializeResult = HtmlResult<{ data: string }>;

/** Resolves the installed HTML port API on `editor`, if any. */
export const resolveHtmlApi = (editor: Editor): EditorHtmlPortApi | undefined =>
  editor.getPort(EditorHtmlApiPort);

/** Parses an HTML fragment into a `ContentSlice` using `editor`'s installed `HtmlPlugin`. */
export const htmlParseSlice = (
  editor: Editor,
  html: string,
  options?: Record<string, unknown>
): HtmlSliceParseResult =>
  resolveHtmlApi(editor)?.parseSlice(html, options) as HtmlSliceParseResult;
