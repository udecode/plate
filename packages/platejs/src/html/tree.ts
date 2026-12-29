import {
  getDomPlainText,
  real,
  withinDomParseLimits,
} from './html-dom.internal';
import {
  getHtmlByteLength,
  resolveTextParseLimits,
} from './htmlLimits.internal';
import { inlineHtmlDocumentStyleRules } from './htmlStyleInlineCore.internal';
import { sanitizeHtmlDom, unsafeContentDiagnostic } from './policy';
import type {
  HtmlDiagnostic,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlSourceLocation,
  HtmlWarningDiagnostic,
} from './types';

export type HtmlKind = 'document' | 'slice';

/** What a parser makes of a source: a document of its own. */
type HtmlTree = Readonly<{
  document: Document;
  /** Where an element stands in the source, if the parser knows. */
  locate?: (element: Element) => HtmlSourceLocation | null;
  recovery?: readonly HtmlWarningDiagnostic[];
}>;

/** A parser. A browser has its own, and a server has `parse5`. */
export type HtmlTreeReader = (
  source: string,
  kind: HtmlKind,
  options: Readonly<{ limits: HtmlParseLimits; recovery: boolean }>
) => HtmlTree;

type HtmlRootOptions = Readonly<{
  admitsMathml: boolean;
  allowUploadBlobs: boolean;
  limits?: Partial<HtmlParseLimits>;
  lossPolicy: 'allow' | 'reject';
  /** The text beside this HTML. HTML that says nothing more has no root. */
  plainText?: string;
  read: HtmlTreeReader;
  recovery: boolean;
  skipMaxBytes: boolean;
}>;

type HtmlRoot =
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>
  | Readonly<{
      diagnostics: HtmlDiagnostic[];
      ok: true;
      root: Element | null;
      /** Checks the content again, for example after a plugin changed it. */
      sanitize: () => void;
    }>;

const EXCERPT = 160;
/** Rows and cells without a table, which a parser would drop. */
const BARE_TABLE = /^\s*<(?:tr|td|th|thead|tbody|tfoot)\b/i;
const STYLE = /<style\b/i;

export class HtmlLimitError extends Error {
  readonly diagnostic: HtmlErrorDiagnostic;

  constructor(limit: keyof HtmlParseLimits, maximum: number, actual: number) {
    super(`HTML ${limit} limit ${maximum} was exceeded by ${actual}.`);
    this.name = 'HtmlLimitError';
    this.diagnostic = {
      actual,
      code: 'html-limit-exceeded',
      limit,
      maximum,
      message: this.message,
      severity: 'error',
    };
  }
}

export const sourceLocation = (
  source: string,
  start: number,
  end: number,
  tag?: string
): HtmlSourceLocation => ({
  endCodeUnit: end,
  excerpt: source
    .slice(start, Math.min(end, start + EXCERPT))
    .replace(/[\uD800-\uDBFF]$/, ''),
  kind: 'source',
  startCodeUnit: start,
  ...(tag && { tag }),
});

/** Names the first half of a character that stands without its other half. */
const malformedText = (given: string, source: string) => {
  let at = 0;
  while (given[at] === source[at]) at += 1;
  return {
    code: 'html-malformed-text',
    impact: 'lossy',
    message: 'HTML has a lone UTF-16 surrogate, which U+FFFD replaces.',
    source: sourceLocation(source, at, at + 1),
  } as const;
};

/** The place of an element, without the tag that this file put in front. */
const without = (
  lead: string,
  place: HtmlSourceLocation
): HtmlSourceLocation =>
  place.kind === 'source' && lead
    ? {
        ...place,
        endCodeUnit: Math.max(0, place.endCodeUnit - lead.length),
        startCodeUnit: Math.max(0, place.startCodeUnit - lead.length),
      }
    : place;

/** The body of a page. A set of frames has none. */
const bodyOf = (page: Document): Element => {
  const own = page.body as Element | null;
  if (own?.localName === 'body') return own;
  const made = page.createElement('body');
  if (own) {
    for (let kid = own.firstChild; kid; kid = own.firstChild) made.append(kid);
    own.replaceWith(made);
  } else page.documentElement.append(made);
  return made;
};

const setContent = (body: Element, from: Element): void => {
  const style = from.getAttribute('style');
  if (from !== body) {
    const kids: Node[] = [];
    for (let kid = from.firstChild; kid; kid = kid.nextSibling) kids.push(kid);
    body.replaceChildren();
    for (const kid of kids) body.append(kid);
  }
  for (const name of body.getAttributeNames()) body.removeAttribute(name);
  if (style) body.setAttribute('style', style);
};

/** Parses a source, and leaves its safe content in the body of the page it makes. */
export const readHtmlRoot = (
  given: string,
  kind: HtmlKind,
  options: HtmlRootOptions
): HtmlRoot => {
  const { lossPolicy, read, recovery } = options;
  const limits = resolveTextParseLimits('HTML', options.limits);
  const diagnostics: HtmlDiagnostic[] = [];
  const fail = (error: HtmlErrorDiagnostic): HtmlRoot => ({
    diagnostics: [error, ...diagnostics],
    ok: false,
  });
  if (!options.skipMaxBytes) {
    const bytes = getHtmlByteLength(given);
    if (bytes > limits.maxBytes) {
      return fail(
        new HtmlLimitError('maxBytes', limits.maxBytes, bytes).diagnostic
      );
    }
  }
  const source = given.toWellFormed();
  if (source !== given) {
    const malformed = malformedText(given, source);
    if (lossPolicy === 'reject') {
      return fail({ ...malformed, severity: 'error' });
    }
    diagnostics.push({ ...malformed, severity: 'warning' });
  }
  const lead = kind === 'document' && BARE_TABLE.test(source) ? '<table>' : '';
  try {
    const tree = read(lead + source, kind, { limits, recovery });
    const page = real(tree.document);
    const body = bodyOf(page);
    const html = page.documentElement;
    const isPage = kind === 'document';
    withinDomParseLimits(
      [isPage ? tree.document : body],
      limits.maxNodes,
      limits.maxDepth,
      (limit, actual) => {
        throw new HtmlLimitError(limit, limits[limit], actual);
      }
    );
    if (STYLE.test(source)) {
      inlineHtmlDocumentStyleRules(isPage ? tree.document : body, limits, {
        removeStyleNodes: false,
      });
    }
    const sanitize = (root: Element) =>
      sanitizeHtmlDom(
        root,
        (element, removal, path) => {
          const tag = element.localName.toLowerCase();
          const place = tree.locate?.(element) ?? { kind: 'tree', path, tag };
          diagnostics.push(
            unsafeContentDiagnostic(
              removal,
              { source: without(lead, place) },
              lossPolicy
            )
          );
        },
        {
          admitsMathml: options.admitsMathml,
          allowUploadBlobs: options.allowUploadBlobs,
          base: body,
        }
      );
    sanitize(isPage ? html : body);
    for (const diagnostic of tree.recovery ?? []) {
      const { source: place } = diagnostic as { source?: HtmlSourceLocation };
      diagnostics.push(
        place
          ? ({
              ...diagnostic,
              source: without(lead, place),
            } as HtmlWarningDiagnostic)
          : diagnostic
      );
    }
    let content = body;
    if (isPage) {
      const roots = [...html.querySelectorAll('[data-editor="true"]')];
      if (html.getAttribute('data-editor') === 'true') {
        roots.unshift(body);
        const styles = [html, body].flatMap(
          (element) => element.getAttribute('style') ?? []
        );
        if (styles.length) body.setAttribute('style', styles.join('; '));
      }
      if (roots.length > 1) {
        return fail({
          code: 'html-multiple-editor-roots',
          count: roots.length,
          message: `HTML contains ${roots.length} elements marked data-editor="true".`,
          severity: 'error',
        });
      }
      content = roots[0] ?? body;
    }
    const { plainText } = options;
    if (plainText && getDomPlainText(content) === plainText) {
      return { diagnostics, ok: true, root: null, sanitize: () => {} };
    }
    setContent(body, content);
    return {
      diagnostics,
      ok: true,
      root: body,
      sanitize: () => sanitize(body),
    };
  } catch (error) {
    if (error instanceof HtmlLimitError) return fail(error.diagnostic);
    return fail({
      code: 'html-invalid-source',
      message: error instanceof Error ? error.message : 'HTML parsing failed.',
      reason: 'parser-failure',
      severity: 'error',
    });
  }
};
