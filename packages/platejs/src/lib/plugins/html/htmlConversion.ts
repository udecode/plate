import type { EditorDocumentValue } from '../../../facade';
import {
  assertDetachedPlugins,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../internal/plugin/conversionLaws';
import { withPlateFormatCompilation } from '../../editor/withPlite';
import { createBrowserHtmlDocument } from './htmlLimits.internal';
import type { ParseHtmlToRoot } from './htmlParserBackend.types.internal';
import {
  HtmlPlugin,
  parseHtmlWithEditor,
  serializeHtmlDocumentWithState,
} from './HtmlPlugin';
import type {
  HtmlDocumentParseResult,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlWarningDiagnostic,
} from './htmlTypes';

export const parseHtmlWithDocument = (
  source: string,
  options: HtmlParseOptions,
  getOwnerDocument: () => Document,
  parseRoot?: ParseHtmlToRoot
): HtmlDocumentParseResult => {
  assertDetachedPlugins('HTML parse', options);
  resolveLossPolicy(options.lossPolicy);
  resolveTextParseLimits('HTML', options.limits);
  const ownerDocument = getOwnerDocument();

  return withPlateFormatCompilation(
    {
      plugins: [HtmlPlugin, ...options.plugins],
      ...(options.schema ? { schema: options.schema } : {}),
    },
    ({ editor, readState }) =>
      parseHtmlWithEditor(
        editor,
        source,
        options,
        ownerDocument,
        readState,
        parseRoot
      )
  );
};

export const parseHtml = (
  source: string,
  options: HtmlParseOptions
): HtmlDocumentParseResult =>
  parseHtmlWithDocument(source, options, createBrowserHtmlDocument);

/**
 * Serialize a Plate document into semantic HTML using the configured plugins'
 * HTML mappings.
 */
export const serializeHtml = (
  document: EditorDocumentValue,
  options: HtmlSerializeOptions
): HtmlSerializeResult => {
  assertDetachedPlugins('HTML serialization', options);
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const projection = resolveFormatProjection(options.projection);

  return withPlateFormatCompilation(
    {
      plugins: [HtmlPlugin, ...options.plugins],
      ...(options.schema ? { schema: options.schema } : {}),
    },
    ({ editor, readDocument }) =>
      readDocument(document, projection, (state, ownedDocument, diagnostics) =>
        serializeHtmlDocumentWithState(
          editor,
          state,
          ownedDocument,
          diagnostics as readonly HtmlWarningDiagnostic[],
          lossPolicy
        )
      )
  );
};
