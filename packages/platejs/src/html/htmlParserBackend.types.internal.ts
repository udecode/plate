import type {
  HtmlDiagnostic,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlWarningDiagnostic,
} from './types';

type HtmlBackendParseOptions = Readonly<{
  admitsMathml?: boolean;
  allowUploadBlobs?: boolean;
  limits?: Partial<HtmlParseLimits>;
  skipMaxBytes?: boolean;
  skipWhenPlainTextEquals?: string;
}>;

export type HtmlBackendParseResult =
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>
  | Readonly<{
      diagnostics: readonly HtmlWarningDiagnostic[];
      ok: true;
      plainText?: string | null;
      root: Element;
      skippedPlainTextMatch?: false;
    }>
  | Readonly<{
      diagnostics: readonly HtmlWarningDiagnostic[];
      ok: true;
      skippedPlainTextMatch: true;
    }>;

export type ParseHtmlToRoot = (
  source: string,
  kind: 'document' | 'slice',
  getTargetDocument: () => Document | undefined,
  options?: HtmlBackendParseOptions
) => HtmlBackendParseResult;
