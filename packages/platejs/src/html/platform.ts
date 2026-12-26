import type { CompiledSchema, Descendant } from '../core';
import { isElementNode } from '../core';
import { compileHtmlToNodes } from './html-parse';
import {
  parseHtmlAttrs,
  scanHtmlTokens,
  VOID_HTML_TAGS,
  words,
} from './html-scan';
import {
  decideHtmlAttribute,
  decideSafeUrl,
  HTML_UNSAFE_TAGS,
  type HtmlUnsafeRemoval,
  unsafeContentDiagnostic,
} from './htmlSafety';
import type {
  HtmlDiagnostic,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlWarningDiagnostic,
} from './types';

export const htmlInputSlots = {};

export function getHtmlDocument(): Document | undefined {
  return undefined;
}

export function toTrustedHtml(html: string, _view?: unknown): string {
  return html;
}

const INLINE_TAGS =
  /*#__PURE__*/
  words(
    'a abbr b br button cite code del em font i img input ins kbd label mark q s small span strike strong sub sup time u'
  );
const NOOP = () => {};
const limitErr = (
  limit: keyof HtmlParseLimits,
  actual: number,
  maximum: number
) => ({
  diagnostics: [
    {
      actual,
      code: 'html-limit-exceeded' as const,
      limit,
      maximum,
      message: `HTML ${limit} limit ${maximum} exceeded by ${actual}.`,
      severity: 'error' as const,
    },
  ] as readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]],
  ok: false as const,
});

/** Headless fallback HTML parser for Node/worker environments without DOMParser (tree-shaken out of browser bundles). */
export function parseHeadlessHtml(
  source: string,
  limits: HtmlParseLimits,
  policy: 'allow' | 'reject',
  opts: Readonly<{
    admitsIframe: boolean;
    admitsMathml: boolean;
    allowImages: boolean;
    htmlCodecs?: ReadonlyMap<string, unknown>;
    inlineElementTypes?: ReadonlySet<string>;
    known: ReadonlySet<string>;
    schema?: CompiledSchema;
    useH: boolean;
    voidElementTypes?: ReadonlySet<string>;
  }>
):
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>
  | Readonly<{
      diagnostics: readonly HtmlWarningDiagnostic[];
      inlineOnly: boolean;
      nodes: Descendant[];
      ok: true;
    }> {
  const ds: HtmlDiagnostic[] = [];
  let d = 0;
  let md = 0;
  let blk = false;
  const pushU = (tag: string, r: HtmlUnsafeRemoval) =>
    ds.push(
      unsafeContentDiagnostic(
        r,
        { source: { kind: 'tree', path: [], tag } },
        policy
      )
    );

  scanHtmlTokens(source, {
    onSkipRawTag: (t, _r, cl) => {
      if (!cl) {
        pushU(t, {
          action: 'removed',
          impact: t === 'svg' || t === 'iframe' ? 'lossy' : 'lossless',
          kind: 'element',
          message: `Removed unsafe HTML element <${t}>.`,
        });
      }
    },
    onTag: (t, raw, cl, sc) => {
      if (cl) {
        d = Math.max(0, d - 1);
        return;
      }
      if (!sc && !VOID_HTML_TAGS.has(t)) {
        d += 1;
        if (d > md) md = d;
      }
      if (!INLINE_TAGS.has(t)) blk = true;
      if (
        HTML_UNSAFE_TAGS.has(t) ||
        t === 'svg' ||
        (t === 'math' && !opts.admitsMathml)
      ) {
        pushU(t, {
          action: 'removed',
          impact: t === 'svg' || t === 'math' ? 'lossy' : 'lossless',
          kind: 'element',
          message: `Removed unsafe HTML element <${t}>.`,
        });
      }
      if (raw) {
        const attrs = parseHtmlAttrs(raw);
        for (const [k, v] of Object.entries(attrs)) {
          const dec = decideHtmlAttribute(t, k, v);
          if (dec && 'removal' in dec) pushU(t, dec.removal);
        }
        const cw = attrs['data-editor-html-column-width'];
        if (
          cw !== undefined &&
          !(Number.isFinite(Number(cw)) && Number(cw) > 0)
        ) {
          ds.push({
            action: 'dropped',
            code: 'html-unsupported-content',
            impact: 'lossy',
            kind: 'attribute',
            message: 'Invalid column width.',
            owner: 'column',
            phase: 'parse',
            severity: 'warning',
          });
        }
      }
    },
    onText: NOOP,
    skipRawTags: words(
      opts.admitsIframe
        ? 'embed noscript object script style svg title'
        : 'embed iframe noscript object script style svg title'
    ),
    voidTags: VOID_HTML_TAGS,
  });

  if (md > limits.maxDepth) return limitErr('maxDepth', md, limits.maxDepth);
  const errs = ds.filter((x) => x.severity === 'error');
  if (errs.length) {
    return {
      diagnostics: [
        ...errs,
        ...ds.filter((x) => x.severity !== 'error'),
      ] as unknown as readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]],
      ok: false,
    };
  }
  const adaptH = (ns: Descendant[]): Descendant[] =>
    ns.flatMap((n): Descendant[] => {
      if (!isElementNode(n)) return [n];
      const ch = adaptH(n.children as Descendant[]);
      if (n.type === 'link') {
        const dec =
          typeof n.url === 'string' ? decideSafeUrl('navigation', n.url) : null;
        if (!dec?.ok) return ch;
        return [{ ...n, children: ch, url: dec.url }];
      }
      if (opts.useH && /^h[1-6]$/.test(n.type)) {
        return [
          { ...n, children: ch, level: Number(n.type[1]), type: 'heading' },
        ];
      }
      return [ch === n.children ? n : { ...n, children: ch }];
    });
  const nodes = adaptH(
    compileHtmlToNodes(source, {
      allowImages: opts.allowImages,
      htmlCodecs: opts.htmlCodecs,
      inlineElementTypes: opts.inlineElementTypes,
      knownMarkKeys: opts.known,
      schema: opts.schema,
      voidElementTypes: opts.voidElementTypes,
    })
  );
  let count = 0;
  let maxD = 0;
  const walk = (list: readonly Descendant[], depth: number) => {
    if (depth > maxD) maxD = depth;
    for (const n of list) {
      count += 1;
      if (count > limits.maxNodes || depth > limits.maxDepth) return;
      if (isElementNode(n)) walk(n.children, depth + 1);
    }
  };
  walk(nodes, 1);
  if (count > limits.maxNodes || maxD > limits.maxDepth) {
    const limit = count > limits.maxNodes ? 'maxNodes' : 'maxDepth';
    return limitErr(limit, limit === 'maxNodes' ? count : maxD, limits[limit]);
  }
  return {
    diagnostics: ds.filter(
      (x): x is HtmlWarningDiagnostic => x.severity === 'warning'
    ),
    inlineOnly:
      !blk &&
      nodes.length === 1 &&
      isElementNode(nodes[0]) &&
      nodes[0].type === 'paragraph',
    nodes,
    ok: true,
  };
}
