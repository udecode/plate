import type {
  HtmlDiagnostic,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlWarningDiagnostic,
} from './types';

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
  getTargetDocument: () => Document,
  options?: HtmlBackendParseOptions
) => HtmlBackendParseResult;

export type CodecHtmlAstElement = {
  readonly attrs: Record<string, string>;
  readonly children: CodecHtmlAstNode[];
  readonly kind: 'element';
  readonly tag: string;
};

export type CodecHtmlAstNode =
  | CodecHtmlAstElement
  | { readonly kind: 'text'; text: string };

export interface HtmlPrepareNodeLike {
  readonly nextSibling: HtmlPrepareNodeLike | null;
  readonly nodeType: 1 | 3;
  readonly previousSibling: HtmlPrepareNodeLike | null;
  readonly remove: () => void;
  textContent: string;
}

export interface HtmlPrepareElementLike extends HtmlPrepareNodeLike {
  readonly append: (
    ...nodes: Array<CodecHtmlAstNode | HtmlPrepareNodeLike>
  ) => void;
  readonly before: (
    ...nodes: Array<CodecHtmlAstNode | HtmlPrepareNodeLike>
  ) => void;
  readonly childNodes: readonly HtmlPrepareNodeLike[];
  readonly children: readonly HtmlPrepareElementLike[];
  readonly firstChild: HtmlPrepareNodeLike | null;
  readonly getAttribute: (name: string) => string | null;
  readonly hasAttribute: (name: string) => boolean;
  id: string;
  readonly matches: (selector: string) => boolean;
  readonly nodeType: 1;
  readonly querySelector: (selector: string) => HtmlPrepareElementLike | null;
  readonly querySelectorAll: (selector: string) => HtmlPrepareElementLike[];
  readonly removeAttribute: (name: string) => void;
  readonly replaceWith: (
    ...nodes: Array<CodecHtmlAstNode | HtmlPrepareNodeLike>
  ) => void;
  readonly setAttribute: (name: string, value: string) => void;
  readonly tagName: string;
}

export interface HtmlPrepareDocumentLike {
  readonly createElement: (tag: string) => HtmlPrepareElementLike;
  readonly getElementById: (id: string) => HtmlPrepareElementLike | null;
  readonly querySelector: (selector: string) => HtmlPrepareElementLike | null;
  readonly querySelectorAll: (selector: string) => HtmlPrepareElementLike[];
}

export type ParseHtmlToCodecAst = (
  source: string,
  allowEmbed: boolean,
  skipRawTags?: ReadonlySet<string>
) => CodecHtmlAstNode[];

export type PrepareCodecHtmlAst = (
  source: string,
  allowEmbed: boolean,
  prepareFns: ReadonlyArray<
    (ctx: { readonly document: HtmlPrepareDocumentLike }) => void
  >,
  parseAst?: ParseHtmlToCodecAst
) => CodecHtmlAstNode[];
