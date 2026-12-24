import type { Editor } from './editor-types';
import { EditorHtmlApiPort, type EditorHtmlPortApi } from './ports';
import { valueGet } from './queries/roots';
import type { ContentSlice, RootKey } from './tree-api';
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

/** Result returned by `parseHtml`, `htmlParse`, and `htmlParseDocument`. */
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

/** Result returned by `htmlParseSlice`. */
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

/** Result returned by `serializeHtml` and `htmlSerialize`. */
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

/** Branch editors skip plugin activation, so fall back to the plugin API. */
export const resolveHtmlApi = (
  editor: Editor
): EditorHtmlPortApi | undefined => {
  const port = editor.getPort(EditorHtmlApiPort);
  if (port) return port;
  const entry = editor.kit.pluginsByKey.get('html');
  return (entry && editor._resolvePlugin('html', entry.handle).api) as
    | EditorHtmlPortApi
    | undefined;
};

const requireHtmlPort = (editor: Editor) => {
  const port = resolveHtmlApi(editor);
  if (!port) {
    throw new Error(
      'HtmlPlugin is not installed on this editor. Add HtmlPlugin to plugins/extensions first.'
    );
  }
  return port;
};

/** Deserializes HTML into block descendants via `editor`'s installed `HtmlPlugin`. */
export const htmlDeserialize = (
  editor: Editor,
  html = ''
): readonly Descendant[] => requireHtmlPort(editor).deserialize(html);

/** Parses HTML using the installed `HtmlPlugin` on `editor`. */
export const htmlParse = (
  editor: Editor,
  html: string,
  options?: Record<string, unknown>
): HtmlDocumentParseResult =>
  requireHtmlPort(editor).parse(html, options) as HtmlDocumentParseResult;

/** Parses a full HTML document using the installed `HtmlPlugin` on `editor`. */
export const htmlParseDocument = (
  editor: Editor,
  html: string,
  options?: Record<string, unknown>
): HtmlDocumentParseResult =>
  requireHtmlPort(editor).parseDocument(
    html,
    options
  ) as HtmlDocumentParseResult;

/** Parses an HTML fragment into a `ContentSlice` using `editor`'s installed `HtmlPlugin`. */
export const htmlParseSlice = (
  editor: Editor,
  html: string,
  options?: Record<string, unknown>
): HtmlSliceParseResult =>
  resolveHtmlApi(editor)?.parseSlice(html, options) as HtmlSliceParseResult;

/** Serializes `editor`'s document (or provided nodes) to HTML via the installed `HtmlPlugin`. */
export const htmlSerialize = (
  editor: Editor,
  options?: Record<string, unknown>
): HtmlSerializeResult => {
  const isDirect =
    options !== undefined &&
    (Array.isArray(options) ||
      (typeof options === 'object' && 'children' in options));
  const resolved =
    isDirect ||
    (options && 'document' in options && options.document !== undefined)
      ? options
      : { ...options, document: valueGet(editor) };
  return requireHtmlPort(editor).serialize(resolved) as HtmlSerializeResult;
};
