import type { Descendant, DocumentValue } from '../core';
import {
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
} from '../interchange/authored-projection.internal';
import {
  assertOptionsObject,
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  partitionErrorFirstDiagnostics,
  resolveFormatProjection,
  resolveLossPolicy,
} from '../interchange/conversion-laws';
import { resolveCompiledPlugins, serializeHtmlCore } from './browser-codec';
import type {
  HtmlDiagnostic,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlWarningDiagnostic,
} from './types';

/** Serializes a document value or node list into an HTML string. */
export const serializeNodesToHtml = (
  source: DocumentValue | readonly Descendant[],
  options?: HtmlSerializeOptions & { readonly includeEditorAttrs?: boolean }
): string =>
  serializeHtmlCore(
    source,
    {
      ...options,
      compiledPlugins: resolveCompiledPlugins(options?.plugins),
      schema: options?.schema,
    },
    [],
    'allow'
  );

/** Serialize a Plate document or node list into semantic HTML. */
export function serializeHtml(
  source: DocumentValue | readonly Descendant[],
  options?: HtmlSerializeOptions & { readonly includeEditorAttrs?: boolean }
): HtmlSerializeResult {
  assertOptionsObject('HTML serialize', options, true);
  const lossPolicy = resolveLossPolicy(options?.lossPolicy);
  const projection = resolveFormatProjection(options?.projection);
  const doc: DocumentValue = Array.isArray(source)
    ? { children: source as readonly Descendant[] }
    : (source as DocumentValue);
  if (!projection && hasPendingAuthoredDocument(doc)) {
    throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  const projected = projection
    ? projectAuthoredDocument(doc, { projection }).document
    : doc;
  const diagnostics: HtmlDiagnostic[] = [];
  const data = serializeHtmlCore(
    projected,
    {
      ...options,
      compiledPlugins: resolveCompiledPlugins(options?.plugins),
      schema: options?.schema,
    },
    diagnostics,
    lossPolicy
  );
  if (lossPolicy === 'reject') {
    const partitioned = partitionErrorFirstDiagnostics(diagnostics);
    if (partitioned) return { diagnostics: partitioned, ok: false };
  }
  const warnings: HtmlWarningDiagnostic[] = diagnostics.filter(
    (d): d is HtmlWarningDiagnostic => d.severity === 'warning'
  );
  if (projected.meta) {
    for (const key of Object.keys(projected.meta)) {
      warnings.push({
        code: 'html-unsupported-metadata',
        impact: 'lossy',
        key,
        message: 'HTML omits document metadata.',
        severity: 'warning',
      });
    }
  }
  return {
    data,
    diagnostics: warnings,
    ok: true,
  };
}
