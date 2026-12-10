import { resolveTextParseLimits } from '../../../internal/plugin/conversionLaws';
import {
  domCreateElement,
  domDocumentBody,
  domFirstChild,
  domGetAttribute,
  domNextSibling,
  domNodeType,
  domRemoveAttribute,
  domReplaceChildren,
  domSetAttribute,
  domTagName,
  getDomPlainText,
} from './htmlDom';
import { getHtmlByteLength } from './htmlLimits.internal';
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
} from './htmlTypes';

const HAS_STYLE_TAG_RE = /<style\b/i;

const getDocumentElementSafe = (doc: Document): HTMLElement | null => {
  const descriptor = Object.getOwnPropertyDescriptor(
    Document.prototype,
    'documentElement'
  );
  const getter: unknown = descriptor
    ? Reflect.get(descriptor, 'get')
    : undefined;

  return typeof getter === 'function'
    ? Reflect.apply(getter as () => HTMLElement | null, doc, [])
    : doc.documentElement;
};

const importNodeSafe = (doc: Document, node: Node): Node => {
  const descriptor = Object.getOwnPropertyDescriptor(
    Document.prototype,
    'importNode'
  );
  const method: unknown = descriptor
    ? Reflect.get(descriptor, 'value')
    : undefined;

  return typeof method === 'function'
    ? Reflect.apply(
        method as (importedNode: Node, deep: boolean) => Node,
        doc,
        [node, true]
      )
    : doc.importNode(node, true);
};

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
  let nodes = 1;

  if (nodes > limits.maxNodes) {
    return limitError('maxNodes', limits.maxNodes, nodes);
  }

  const walk = (parent: Node, depth: number): HtmlBackendParseResult | null => {
    if (depth > limits.maxDepth) {
      return limitError('maxDepth', limits.maxDepth, depth);
    }

    for (
      let child = domFirstChild(parent);
      child;
      child = domNextSibling(child)
    ) {
      nodes += 1;
      if (nodes > limits.maxNodes) {
        return limitError('maxNodes', limits.maxNodes, nodes);
      }

      const nextDepth = depth + 1;

      if (nextDepth > limits.maxDepth) {
        return limitError('maxDepth', limits.maxDepth, nextDepth);
      }

      if (domNodeType(child) === 1) {
        const childErr = walk(child, nextDepth);

        if (childErr) return childErr;

        if (
          domTagName(child as Element).toLowerCase() === 'template' &&
          'content' in child
        ) {
          nodes += 1;
          if (nodes > limits.maxNodes) {
            return limitError('maxNodes', limits.maxNodes, nodes);
          }
          if (nextDepth + 1 > limits.maxDepth) {
            return limitError('maxDepth', limits.maxDepth, nextDepth + 1);
          }

          const templateErr = walk(
            (child as HTMLTemplateElement).content,
            nextDepth + 1
          );

          if (templateErr) return templateErr;
        }
      }
    }

    return null;
  };

  for (const root of roots) {
    if (!root) continue;
    const err = walk(root, 0);

    if (err) return err;
  }

  return null;
};

const collectEditorRoots = (node: Node, roots: HTMLElement[]) => {
  if (
    domNodeType(node) === 1 &&
    domGetAttribute(node as HTMLElement, 'data-editor') === 'true'
  ) {
    roots.push(node as HTMLElement);
  }

  for (let child = domFirstChild(node); child; child = domNextSibling(child)) {
    if (domNodeType(child) !== 1) continue;
    collectEditorRoots(child, roots);
  }
};

const syncRootStyle = (root: HTMLElement, style: string | null) => {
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

    const BrowserDOMParser = globalThis.DOMParser;

    if (kind === 'document' && BrowserDOMParser !== undefined) {
      const parsedDoc = new BrowserDOMParser().parseFromString(
        source,
        'text/html'
      );
      const limitErr = checkDomParseLimits([parsedDoc], limits);

      if (limitErr) return limitErr;

      if (HAS_STYLE_TAG_RE.test(source)) {
        inlineHtmlDocumentStyleRules(parsedDoc, limits, {
          removeStyleNodes: false,
        });
      }

      const docElement = getDocumentElementSafe(parsedDoc);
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

      const editorRoots: HTMLElement[] = [];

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
          imported.push(importNodeSafe(targetDocument, child));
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

    template.innerHTML = source;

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

    let selected: HTMLElement = scratchContainer;
    let rootStyle: string | null = null;

    if (kind === 'document') {
      const editorRoots: HTMLElement[] = [];

      for (
        let child = domFirstChild(scratchContainer);
        child;
        child = domNextSibling(child)
      ) {
        if (domNodeType(child) === 1) collectEditorRoots(child, editorRoots);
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
          : importNodeSafe(targetDocument, child)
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
