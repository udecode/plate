import type {
  HtmlDiagnostic,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlWarningDiagnostic,
} from './htmlTypes';

type HtmlBackendParseOptions = Readonly<{
  admitsMathml?: boolean;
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
      root: HTMLElement;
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
  getTargetDocument: () => Document,
  options?: HtmlBackendParseOptions
) => HtmlBackendParseResult;
