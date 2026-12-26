import { getHtmlDocument } from '#html-platform-source';

import { toTrustedHtml } from '../dom/trusted-html';
import {
  domCreateElement,
  domDocumentBody,
  domDocumentElement,
  domFirstChild,
  domGetAttribute,
  domImportNode,
  domNamespaceURI,
  domNextSibling,
  domParentElement,
  domQuerySelectorAll,
  domRemoveAttribute,
  domReplaceChildren,
  domSetAttribute,
  domTagName,
  domTextContent,
  getDomPlainText,
  withinDomParseLimits,
} from './html-dom.internal';
import {
  forEachStyleRule,
  MAX_CSS_MATCHED_DECLARATIONS,
  MAX_CSS_MATCHES_PER_RULE,
  MAX_CSS_SELECTOR_COMPOUNDS,
  MAX_INLINED_STYLE_BYTES,
  type MatchedDeclaration,
  mergeInlinedStyle,
  NON_STYLE_CONTAINER_TAGS,
  shouldInlineStyleElement,
} from './htmlCssCommon.internal';
import {
  DEFAULT_TEXT_PARSE_LIMITS,
  getHtmlByteLength,
  resolveTextParseLimits,
} from './htmlLimits.internal';
import type {
  HtmlBackendParseResult,
  HtmlPrepareDocumentLike,
  ParseHtmlToRoot,
  PrepareCodecHtmlAst,
} from './htmlParserBackend.types.internal';
import {
  htmlTreeLocation,
  unsafeContentDiagnostic,
} from './htmlRules.internal';
import { sanitizeHtmlDom } from './htmlSafety';
import type {
  HtmlDiagnostic,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlWarningDiagnostic,
} from './types';

const HAS_STYLE_TAG_RE = /<style\b/i;
const HTML_NAMESPACE_URI = 'http://www.w3.org/1999/xhtml';

const selectorSpecificity = (raw: string): number | null => {
  const s = raw.trim().replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  if (!s) return null;
  const noAttr = s.replace(/\[[^[\]]*\]/g, '.');
  if (/[[\]:]/.test(noAttr)) return null;
  const parts = noAttr.split(/[\s>+~]+/).filter(Boolean);
  if (!parts.length || parts.length > MAX_CSS_SELECTOR_COMPOUNDS) return null;
  let id = 0;
  let cls = 0;
  let tag = 0;
  for (const p of parts) {
    id += (p.match(/#/g) ?? []).length;
    cls += (p.match(/\./g) ?? []).length;
    if (!/^[#.*]/.test(p)) tag += 1;
  }
  return (
    Math.min(id, 999) * 1_000_000 +
    Math.min(cls, 999) * 1000 +
    Math.min(tag, 999)
  );
};

const isStyleableHtmlEl = (el: Element | null): boolean => {
  for (let cur = el; cur; cur = domParentElement(cur)) {
    const ns = domNamespaceURI(cur);
    if (
      (ns !== null && ns !== HTML_NAMESPACE_URI) ||
      NON_STYLE_CONTAINER_TAGS.has(domTagName(cur).toLowerCase())
    ) {
      return false;
    }
  }
  return true;
};

const inlineBrowserStyleRules = (
  target: ParentNode & Node,
  limits: Partial<HtmlParseLimits>
) => {
  const styleTexts: string[] = [];
  for (const el of domQuerySelectorAll(target, 'style')) {
    const ns = domNamespaceURI(el);
    if (
      (ns !== null && ns !== HTML_NAMESPACE_URI) ||
      !isStyleableHtmlEl(domParentElement(el)) ||
      !shouldInlineStyleElement(
        (name) => domGetAttribute(el, name) ?? undefined
      )
    ) {
      continue;
    }
    const text = domTextContent(el) ?? '';
    if (text.trim()) styleTexts.push(text);
  }
  if (!styleTexts.length) return;

  const matchedByNode = new Map<Element, MatchedDeclaration[]>();
  let totalDecls = 0;
  forEachStyleRule(
    styleTexts,
    limits.maxBytes ?? DEFAULT_TEXT_PARSE_LIMITS.maxBytes,
    (parts, declarations, ruleOrder) => {
      if (totalDecls >= MAX_CSS_MATCHED_DECLARATIONS) return false;
      let anySelector = false;
      let ruleMatches = 0;
      for (const rawSel of parts) {
        const specificity = selectorSpecificity(rawSel);
        if (specificity === null) continue;
        anySelector = true;
        if (
          totalDecls >= MAX_CSS_MATCHED_DECLARATIONS ||
          ruleMatches >= MAX_CSS_MATCHES_PER_RULE
        ) {
          continue;
        }
        let nodes: NodeListOf<Element>;
        try {
          nodes = domQuerySelectorAll(target, rawSel.trim());
        } catch {
          continue;
        }
        for (const el of nodes) {
          if (
            totalDecls >= MAX_CSS_MATCHED_DECLARATIONS ||
            ruleMatches >= MAX_CSS_MATCHES_PER_RULE
          ) {
            break;
          }
          if (!isStyleableHtmlEl(el)) continue;
          ruleMatches += 1;
          let list = matchedByNode.get(el);
          if (!list) matchedByNode.set(el, (list = []));
          for (let dIdx = 0; dIdx < declarations.length; dIdx += 1) {
            if (totalDecls >= MAX_CSS_MATCHED_DECLARATIONS) break;
            const decl = declarations[dIdx];
            totalDecls += 1;
            list.push({
              declOrder: dIdx,
              important: decl.important,
              raw: decl.raw,
              ruleOrder,
              specificity,
            });
          }
        }
      }
      return anySelector;
    }
  );
  let bytes = 0;
  for (const [el, matched] of matchedByNode) {
    if (bytes >= MAX_INLINED_STYLE_BYTES) break;
    const merged = mergeInlinedStyle(
      domGetAttribute(el, 'style') ?? undefined,
      matched
    );
    if (merged !== null && bytes + merged.length <= MAX_INLINED_STYLE_BYTES) {
      bytes += merged.length;
      domSetAttribute(el, 'style', merged);
    }
  }
};

const fail = (
  error: HtmlErrorDiagnostic,
  extra: readonly HtmlDiagnostic[] = []
): HtmlBackendParseResult => ({
  diagnostics: [error, ...extra],
  ok: false,
});

const limitError = (
  limit: keyof HtmlParseLimits,
  maximum: number,
  actual: number
) =>
  fail({
    actual,
    code: 'html-limit-exceeded',
    limit,
    maximum,
    message: `HTML ${limit} limit ${maximum} was exceeded by ${actual}.`,
    severity: 'error',
  });

export const prepareCodecHtmlAst: PrepareCodecHtmlAst = (
  source,
  allowEmbed,
  prepareFns,
  parseAst
) => {
  if (!prepareFns.length) return parseAst(source, allowEmbed);
  const win = getHtmlDocument()?.defaultView;
  const Parser = win?.DOMParser;
  if (!Parser) return parseAst(source, allowEmbed);
  const doc = new Parser().parseFromString(
    toTrustedHtml(source, win),
    'text/html'
  );
  const seen = new Set<unknown>();
  for (const fn of prepareFns) {
    const key = String(fn);
    if (seen.has(fn) || seen.has(key)) continue;
    seen.add(fn);
    seen.add(key);
    try {
      fn({ document: doc as unknown as HtmlPrepareDocumentLike });
    } catch {
      // Ignore prepareDocument errors
    }
  }
  return parseAst(domDocumentBody(doc)?.innerHTML ?? source, allowEmbed);
};

export const parseHtmlToRoot: ParseHtmlToRoot = (
  source,
  kind,
  getTargetDocument,
  {
    admitsMathml = false,
    limits: limitOverrides,
    skipMaxBytes = false,
    skipWhenPlainTextEquals,
  } = {}
) => {
  const limits = resolveTextParseLimits('HTML', limitOverrides);
  if (!skipMaxBytes) {
    const bytes = getHtmlByteLength(source);
    if (bytes > limits.maxBytes) {
      return limitError('maxBytes', limits.maxBytes, bytes);
    }
  }

  try {
    const removals: HtmlWarningDiagnostic[] = [];
    const checkLimits = (root: Node) => {
      let err: HtmlBackendParseResult | null = null;
      withinDomParseLimits([root], limits.maxNodes, limits.maxDepth, (n, a) => {
        err = limitError(n, limits[n], a);
      });
      return err;
    };
    const BrowserDOMParser =
      kind === 'document' ? getHtmlDocument()?.defaultView?.DOMParser : null;
    const useDocParser = Boolean(BrowserDOMParser);
    const targetDocument = getTargetDocument();
    let needsImport: boolean;
    let sanitizeTarget: Element | null;
    let locationBase: Element | null;
    let fallbackSelected: Element | null;
    let includeSelfInRootSearch = true;

    if (BrowserDOMParser) {
      const parsedDoc = new BrowserDOMParser().parseFromString(
        toTrustedHtml(source, getHtmlDocument()?.defaultView),
        'text/html'
      );
      const err = checkLimits(parsedDoc);
      if (err) return err;
      if (HAS_STYLE_TAG_RE.test(source)) {
        inlineBrowserStyleRules(parsedDoc, limits);
      }
      sanitizeTarget = domDocumentElement(parsedDoc);
      fallbackSelected = domDocumentBody(parsedDoc);
      locationBase = fallbackSelected ?? sanitizeTarget;
      needsImport = true;
    } else {
      const scratchDoc =
        targetDocument.implementation?.createHTMLDocument?.('') ??
        targetDocument;
      const template = domCreateElement(
        scratchDoc,
        'template'
      ) as HTMLTemplateElement;
      template.innerHTML = toTrustedHtml(source, targetDocument.defaultView);
      const err = checkLimits(template.content);
      if (err) return err;
      if (HAS_STYLE_TAG_RE.test(source)) {
        inlineBrowserStyleRules(template.content, limits);
      }
      const scratchContainer = domCreateElement(scratchDoc, 'div');
      domReplaceChildren(scratchContainer, template.content);
      sanitizeTarget = scratchContainer;
      locationBase = scratchContainer;
      fallbackSelected = scratchContainer;
      needsImport = scratchDoc !== targetDocument;
      includeSelfInRootSearch = false;
    }

    if (sanitizeTarget && locationBase) {
      const base = locationBase;
      sanitizeHtmlDom(
        sanitizeTarget,
        (el, removal) => {
          removals.push(
            unsafeContentDiagnostic(
              removal,
              { source: htmlTreeLocation(base, el) },
              'allow'
            ) as HtmlWarningDiagnostic
          );
        },
        { admitsMathml }
      );
    }

    let selected = fallbackSelected;
    let rootStyle: string | null = null;
    if (kind === 'document' && sanitizeTarget) {
      const editorRoots = [
        ...(includeSelfInRootSearch &&
        domGetAttribute(sanitizeTarget, 'data-editor') === 'true'
          ? [sanitizeTarget]
          : []),
        ...domQuerySelectorAll(sanitizeTarget, '[data-editor="true"]'),
      ];
      if (editorRoots.length > 1) {
        return fail(
          {
            code: 'html-multiple-editor-roots',
            count: editorRoots.length,
            message: `HTML contains ${editorRoots.length} elements marked data-editor="true".`,
            severity: 'error',
          },
          removals
        );
      }
      if (editorRoots[0]) {
        selected = editorRoots[0];
        rootStyle = domGetAttribute(selected, 'style');
      } else if (useDocParser && selected) {
        rootStyle = domGetAttribute(selected, 'style');
      }
    }

    if (
      !useDocParser &&
      skipWhenPlainTextEquals &&
      selected &&
      getDomPlainText(selected) === skipWhenPlainTextEquals
    ) {
      return { diagnostics: removals, ok: true, skippedPlainTextMatch: true };
    }

    const root =
      domDocumentBody(targetDocument) ??
      domCreateElement(targetDocument, 'body');
    const children: Node[] = [];
    if (selected) {
      for (let c = domFirstChild(selected); c; c = domNextSibling(c)) {
        children.push(needsImport ? domImportNode(targetDocument, c) : c);
      }
    }
    domReplaceChildren(root, ...children);
    if (rootStyle) domSetAttribute(root, 'style', rootStyle);
    else domRemoveAttribute(root, 'style');

    return { diagnostics: removals, ok: true, root };
  } catch (error) {
    return fail({
      code: 'html-invalid-source',
      message: error instanceof Error ? error.message : 'HTML parsing failed.',
      reason: 'parser-failure',
      severity: 'error',
    });
  }
};
