import { getHtmlDocument } from '#html-platform-source';

import { toTrustedHtml } from '../dom/trusted-html';
import {
  domCreateElement,
  domDocumentBody,
  domDocumentElement,
  domFirstChild,
  domGetAttribute,
  domImportNode,
  domNextSibling,
  domRemoveAttribute,
  domReplaceChildren,
  domSetAttribute,
  withinDomParseLimits,
  getDomPlainText,
  isHtmlElement,
} from './html-dom.internal';
import {
  resolveTextParseLimits,
  getHtmlByteLength,
} from './htmlLimits.internal';
import type {
  HtmlBackendParseResult,
  ParseHtmlToRoot,
} from './htmlParserBackend.types.internal';
import {
  htmlTreeLocation,
  unsafeContentDiagnostic,
} from './htmlRules.internal';
import { sanitizeHtmlDom } from './htmlSafety';
import { inlineHtmlDocumentStyleRules } from './htmlStyleInlineCore.internal';
import type {
  HtmlDiagnostic,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlWarningDiagnostic,
} from './types';

const HAS_STYLE_TAG_RE = /<style\b/i;

const limitError = (
  limit: keyof HtmlParseLimits,
  maximum: number,
  actual: number
): HtmlBackendParseResult =>
  Object.freeze({
    diagnostics: Object.freeze<
      readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]]
    >([
      Object.freeze({
        actual,
        code: 'html-limit-exceeded' as const,
        limit,
        maximum,
        message: `HTML ${limit} limit ${maximum} was exceeded by ${actual}.`,
        severity: 'error' as const,
      }),
    ]),
    ok: false as const,
  });

const checkDomParseLimits = (
  roots: ReadonlyArray<Node | null>,
  limits: HtmlParseLimits
): HtmlBackendParseResult | null => {
  let error: HtmlBackendParseResult | null = null;
  withinDomParseLimits(
    roots,
    limits.maxNodes,
    limits.maxDepth,
    (name, actual) => {
      error = limitError(name, limits[name], actual);
    }
  );
  return error;
};

const collectEditorRoots = (node: Element, roots: Element[]) => {
  if (domGetAttribute(node, 'data-editor') === 'true') {
    roots.push(node);
  }

  for (let child = domFirstChild(node); child; child = domNextSibling(child)) {
    if (isHtmlElement(child)) collectEditorRoots(child, roots);
  }
};

const syncRootStyle = (root: Element, style: string | null) => {
  if (style) domSetAttribute(root, 'style', style);
  else domRemoveAttribute(root, 'style');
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

    const BrowserDOMParser = getHtmlDocument()?.defaultView?.DOMParser;
    if (kind === 'document' && BrowserDOMParser) {
      const parsedDoc = new BrowserDOMParser().parseFromString(
        toTrustedHtml(source, getHtmlDocument()?.defaultView),
        'text/html'
      );
      const limitErr = checkDomParseLimits([parsedDoc], limits);

      if (limitErr) return limitErr;

      if (HAS_STYLE_TAG_RE.test(source)) {
        inlineHtmlDocumentStyleRules(parsedDoc, limits, {
          removeStyleNodes: false,
        });
      }

      const docElement = domDocumentElement(parsedDoc);
      const parsedBody = domDocumentBody(parsedDoc);

      // Sanitize the entire document tree (including <head>) before selecting
      // [data-editor="true"] roots so a marked head or noscript subtree can
      // never bypass sanitization.
      if (docElement) {
        sanitizeHtmlDom(
          docElement,
          (element, removal) => {
            removals.push(
              unsafeContentDiagnostic(
                removal,
                { source: htmlTreeLocation(parsedBody ?? docElement, element) },
                'allow'
              ) as HtmlWarningDiagnostic
            );
          },
          { admitsMathml }
        );
      }

      const editorRoots: Element[] = [];

      if (docElement) {
        collectEditorRoots(docElement, editorRoots);
      }

      if (editorRoots.length > 1) {
        return Object.freeze({
          diagnostics: Object.freeze<
            readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]]
          >([
            Object.freeze({
              code: 'html-multiple-editor-roots' as const,
              count: editorRoots.length,
              message: `HTML contains ${editorRoots.length} elements marked data-editor="true".`,
              severity: 'error' as const,
            }),
            ...removals,
          ]),
          ok: false as const,
        });
      }

      const selected = editorRoots[0] ?? parsedBody;
      const targetDocument = getTargetDocument();
      const root =
        domDocumentBody(targetDocument) ??
        domCreateElement(targetDocument, 'body');

      if (selected) {
        const rootStyle = domGetAttribute(selected, 'style');
        const imported: Node[] = [];

        for (
          let child = domFirstChild(selected);
          child;
          child = domNextSibling(child)
        ) {
          imported.push(domImportNode(targetDocument, child));
        }

        domReplaceChildren(root, ...imported);
        syncRootStyle(root, rootStyle);
      } else {
        domReplaceChildren(root);
        syncRootStyle(root, null);
      }

      return Object.freeze({
        diagnostics: Object.freeze(removals),
        ok: true as const,
        root,
      });
    }

    const targetDocument = getTargetDocument();
    const scratchDoc =
      targetDocument.implementation?.createHTMLDocument?.('') ?? targetDocument;
    const template = domCreateElement(
      scratchDoc,
      'template'
    ) as HTMLTemplateElement;

    template.innerHTML = toTrustedHtml(source, targetDocument.defaultView);

    const limitErr = checkDomParseLimits([template.content], limits);

    if (limitErr) return limitErr;

    // Sanitize inside a detached scratch container so a live ownerDocument is
    // never mutated with unsanitized nodes.
    const scratchContainer = domCreateElement(scratchDoc, 'div');

    domReplaceChildren(scratchContainer, template.content);

    if (HAS_STYLE_TAG_RE.test(source)) {
      inlineHtmlDocumentStyleRules(scratchContainer, limits, {
        removeStyleNodes: false,
      });
    }

    sanitizeHtmlDom(
      scratchContainer,
      (element, removal) => {
        removals.push(
          unsafeContentDiagnostic(
            removal,
            { source: htmlTreeLocation(scratchContainer, element) },
            'allow'
          ) as HtmlWarningDiagnostic
        );
      },
      { admitsMathml }
    );

    let selected: Element = scratchContainer;
    let rootStyle: string | null = null;

    if (kind === 'document') {
      const editorRoots: Element[] = [];

      for (
        let child = domFirstChild(scratchContainer);
        child;
        child = domNextSibling(child)
      ) {
        if (isHtmlElement(child)) collectEditorRoots(child, editorRoots);
      }

      if (editorRoots.length > 1) {
        return Object.freeze({
          diagnostics: Object.freeze<
            readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]]
          >([
            Object.freeze({
              code: 'html-multiple-editor-roots' as const,
              count: editorRoots.length,
              message: `HTML contains ${editorRoots.length} elements marked data-editor="true".`,
              severity: 'error' as const,
            }),
            ...removals,
          ]),
          ok: false as const,
        });
      }

      if (editorRoots[0]) {
        selected = editorRoots[0];
        rootStyle = domGetAttribute(selected, 'style');
      }
    }

    if (
      skipWhenPlainTextEquals &&
      getDomPlainText(selected) === skipWhenPlainTextEquals
    ) {
      return Object.freeze({
        diagnostics: Object.freeze(removals),
        ok: true as const,
        skippedPlainTextMatch: true as const,
      });
    }

    const root =
      domDocumentBody(targetDocument) ??
      domCreateElement(targetDocument, 'body');
    const children: Node[] = [];

    for (
      let child = domFirstChild(selected);
      child;
      child = domNextSibling(child)
    ) {
      children.push(
        scratchDoc === targetDocument
          ? child
          : domImportNode(targetDocument, child)
      );
    }

    domReplaceChildren(root, ...children);
    syncRootStyle(root, rootStyle);

    return Object.freeze({
      diagnostics: Object.freeze(removals),
      ok: true as const,
      root,
    });
  } catch (error) {
    return Object.freeze({
      diagnostics: Object.freeze<
        readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]]
      >([
        Object.freeze({
          code: 'html-invalid-source' as const,
          message:
            error instanceof Error ? error.message : 'HTML parsing failed.',
          reason: 'parser-failure' as const,
          severity: 'error' as const,
        }),
      ]),
      ok: false as const,
    });
  }
};
