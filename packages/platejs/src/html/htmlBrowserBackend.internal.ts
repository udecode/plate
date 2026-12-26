import { getHtmlDocument } from '../dom/html-platform';
import { toTrustedHtml } from '../dom/trusted-html';
import { decideInterchangeUrl } from '../interchange/url-policy';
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
import { RAW_SKIP_HTML_TAGS } from './html-scan';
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
  CodecHtmlAstElement,
  CodecHtmlAstNode,
  HtmlBackendParseResult,
  HtmlPrepareDocumentLike,
  ParseHtmlToCodecAst,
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
const HTML_NS = 'http://www.w3.org/1999/xhtml';

const getParser = () => {
  const win = getHtmlDocument()?.defaultView;
  return { Parser: win?.DOMParser, win };
};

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

const isStyleable = (el: Element | null): boolean => {
  for (let cur = el; cur; cur = domParentElement(cur)) {
    const ns = domNamespaceURI(cur);
    if (
      (ns !== null && ns !== HTML_NS) ||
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
      (ns !== null && ns !== HTML_NS) ||
      !isStyleable(domParentElement(el)) ||
      !shouldInlineStyleElement((n) => domGetAttribute(el, n) ?? undefined)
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
      let any = false;
      let ruleMatches = 0;
      for (const rawSel of parts) {
        const specificity = selectorSpecificity(rawSel);
        if (specificity === null) continue;
        any = true;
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
          if (!isStyleable(el)) continue;
          ruleMatches += 1;
          let list = matchedByNode.get(el);
          if (!list) matchedByNode.set(el, (list = []));
          for (
            let dIdx = 0;
            dIdx < declarations.length &&
            totalDecls < MAX_CSS_MATCHED_DECLARATIONS;
            dIdx += 1
          ) {
            totalDecls += 1;
            list.push({
              declOrder: dIdx,
              important: declarations[dIdx].important,
              raw: declarations[dIdx].raw,
              ruleOrder,
              specificity,
            });
          }
        }
      }
      return any;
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

const domChildrenToCodecAst = (
  parent: Node,
  allowEmbed: boolean,
  skipRawTags: ReadonlySet<string>,
  normalizeNbsp = false,
  depth = 0
): CodecHtmlAstNode[] => {
  if (depth >= 256) return [];
  const out: CodecHtmlAstNode[] = [];
  for (let c = parent.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 3) {
      if (c.nodeValue) {
        out.push({
          kind: 'text',
          text: normalizeNbsp
            ? c.nodeValue.replaceAll('\u00A0', ' ')
            : c.nodeValue,
        });
      }
      continue;
    }
    if (c.nodeType !== 1) continue;
    const el = c as Element;
    const tag = el.localName;
    if (skipRawTags.has(tag)) {
      if (allowEmbed && tag === 'iframe') {
        const raw = el.getAttribute('src');
        const d =
          typeof raw === 'string'
            ? decideInterchangeUrl('embed', raw)
            : undefined;
        out.push({
          attrs: d?.ok ? { src: d.url } : {},
          children: [],
          kind: 'element',
          tag,
        });
      }
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of Array.from(el.attributes)) {
      attrs[a.name.toLowerCase()] = a.value;
    }
    out.push({
      attrs,
      children: domChildrenToCodecAst(
        el,
        allowEmbed,
        skipRawTags,
        normalizeNbsp,
        depth + 1
      ),
      kind: 'element',
      tag,
    } satisfies CodecHtmlAstElement);
  }
  return out;
};

export const parseHtmlToCodecAst: ParseHtmlToCodecAst = (
  source,
  allowEmbed,
  skipRawTags = RAW_SKIP_HTML_TAGS
) => {
  const { Parser, win } = getParser();
  if (!Parser) return [];
  const doc = new Parser().parseFromString(
    toTrustedHtml(source, win),
    'text/html'
  );
  return doc.body
    ? domChildrenToCodecAst(
        doc.body,
        allowEmbed,
        skipRawTags,
        /&nbsp\b|Apple-converted-space/i.test(source)
      )
    : [];
};

export const prepareCodecHtmlAst: PrepareCodecHtmlAst = (
  source,
  allowEmbed,
  prepareFns,
  parseAst = parseHtmlToCodecAst
) => {
  if (!prepareFns.length) return parseAst(source, allowEmbed);
  const { Parser, win } = getParser();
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
      // ignore prepareDocument errors on unsupported DOM methods
    }
  }
  return doc.body
    ? domChildrenToCodecAst(doc.body, allowEmbed, RAW_SKIP_HTML_TAGS, true)
    : [];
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
    let includeSelf = true;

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
      includeSelf = false;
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
        ...(includeSelf &&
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
