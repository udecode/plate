import type * as C from '../core';
import {
  hasLivePendingAuthored,
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
  projectLiveAuthoredDocument,
} from '../interchange/authored-projection.internal';
import * as CL from '../interchange/conversion-laws';
import { resolveCodecs } from './registry';
import type * as T from './types';
import { writeHtml } from './write';

type SerializeOptions = T.HtmlSerializeOptions &
  Readonly<{
    compiledPlugins?: C.CompiledPlugins;
    editor?: C.Editor;
    liveSource?: C.Editor;
  }>;

const isWarning = (d: T.HtmlDiagnostic): d is T.HtmlWarningDiagnostic =>
  d.severity === 'warning';

const documentOf = (
  source: C.DocumentJSON | readonly C.NodeJSON[]
): C.DocumentJSON => ('children' in source ? source : { children: source });

export const serializeDocument = (
  source: C.DocumentJSON | readonly C.NodeJSON[],
  options: SerializeOptions
): T.HtmlSerializeResult => {
  const lossPolicy = CL.resolveLossPolicy(options.lossPolicy);
  const projection = CL.resolveFormatProjection(options.projection);
  const given = documentOf(source);
  const hasLivePending = options.liveSource
    ? hasLivePendingAuthored(options.liveSource)
    : false;
  if (!projection && (hasLivePending || hasPendingAuthoredDocument(given))) {
    throw new TypeError(CL.FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  const baseDoc =
    projection && options.liveSource && hasLivePending
      ? projectLiveAuthoredDocument(options.liveSource, projection)
      : given;
  const document = projection
    ? projectAuthoredDocument(baseDoc, { projection }).document
    : baseDoc;
  const diagnostics: T.HtmlDiagnostic[] = [];
  const data = writeHtml(document, {
    codecs: resolveCodecs(options),
    editor: options.editor,
    includeEditorAttrs: options.includeEditorAttrs,
    lossPolicy,
    report: (d) => diagnostics.push(d),
  });
  const errors = CL.partitionErrorFirstDiagnostics(diagnostics);
  if (errors) return { diagnostics: errors, ok: false };
  const lost = Object.keys(document.meta ?? {}).map(
    (key): T.HtmlWarningDiagnostic => ({
      code: 'html-unsupported-metadata',
      impact: 'lossy',
      key,
      message: 'HTML omits document metadata.',
      severity: 'warning',
    })
  );
  return {
    data,
    diagnostics: [...diagnostics.filter(isWarning), ...lost],
    ok: true,
  };
};
