import type {
  AuthoredProjectionDiagnostic,
  EditorDocumentValue,
} from './facade';
import { serializePlatePlainText } from './internal/plugin/compilePlainTextMappings';
import {
  assertOptionsObject,
  isLiveEditor,
  resolveFormatProjection,
} from './internal/plugin/conversionLaws';
import type { StructuralPlainTextDiagnostic } from './internal/plugin/structuralPlainText';
import type { Editor } from './lib/editor';
import type { EditorApplicationSchema } from './lib/editor/editorApplicationSchema';
import type { BasePluginInput } from './lib/editor/pluginRuntimeTypes';
import {
  withPlateFormatCompilation,
  withProjectedFormatEditor,
} from './lib/editor/withPlite';

export type PlainTextDiagnostic =
  | AuthoredProjectionDiagnostic
  | StructuralPlainTextDiagnostic;

export type PlainTextSerializeResult = Readonly<{
  data: string;
  diagnostics: readonly PlainTextDiagnostic[];
}>;

export type PlainTextEditorOptions = Readonly<{
  /**
   * Version of an authored document to export. `accepted` drops pending changes
   * and `proposed` applies them as plain content. Either choice adds an
   * `authored-lossy-projection` warning while changes are pending. Required
   * when the document has pending authored changes; passing an invalid value
   * always throws a `TypeError`. Optional when no authored changes are pending;
   * valid values are a no-op when the editor or `plugins` lacks the authored
   * plugin (a document with pending changes then fails schema validation).
   */
  projection?: 'accepted' | 'proposed';
}>;

export type PlainTextDocumentOptions = PlainTextEditorOptions &
  Readonly<{
    plugins: readonly BasePluginInput[];
    schema?: EditorApplicationSchema;
  }>;

const serializeEditorPlainText = (
  editor: Editor,
  document: EditorDocumentValue,
  options: PlainTextEditorOptions
): PlainTextSerializeResult =>
  withProjectedFormatEditor(
    editor,
    document,
    options.projection,
    (view, state, projectedDocument, projectionDiagnostics) => {
      const result = serializePlatePlainText(
        view,
        {
          content: projectedDocument.children,
          meta: projectedDocument.meta,
          roots: projectedDocument.roots,
        },
        state
      );

      return Object.freeze({
        data: result.data,
        diagnostics: Object.freeze([
          ...projectionDiagnostics,
          ...result.diagnostics,
        ]),
      });
    }
  );

export function serializePlainText(
  editor: Editor,
  options?: PlainTextEditorOptions
): PlainTextSerializeResult;
export function serializePlainText(
  document: EditorDocumentValue,
  options: PlainTextDocumentOptions
): PlainTextSerializeResult;
export function serializePlainText(
  source: Editor | EditorDocumentValue,
  options: PlainTextDocumentOptions | PlainTextEditorOptions = {}
): PlainTextSerializeResult {
  assertOptionsObject('Plain-text serialization', options, true);
  const projection = resolveFormatProjection(options.projection);

  if (isLiveEditor(source)) {
    const extra = options as Partial<PlainTextDocumentOptions>;

    if (extra.plugins !== undefined || extra.schema !== undefined) {
      throw new TypeError(
        'Plain-text serialization from a live editor does not accept plugins or schema options.'
      );
    }

    return serializeEditorPlainText(source, source.read.value(), {
      projection,
    });
  }
  if (!('plugins' in options) || !Array.isArray(options.plugins)) {
    throw new TypeError(
      'Detached plain-text serialization requires plugins configuration.'
    );
  }
  const { plugins, schema } = options;

  return withPlateFormatCompilation(
    { plugins, ...(schema ? { schema } : {}) },
    ({ editor, readDocument }) =>
      readDocument(source, projection, (state, document, diagnostics) => {
        const result = serializePlatePlainText(
          editor,
          {
            content: document.children,
            meta: document.meta,
            roots: document.roots,
          },
          state
        );

        return Object.freeze({
          data: result.data,
          diagnostics: Object.freeze([...diagnostics, ...result.diagnostics]),
        });
      })
  );
}
