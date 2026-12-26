import {
  defaultTreeAdapter,
  ErrorCodes,
  html,
  parse,
  parseFragment,
  type DefaultTreeAdapterMap,
  type DefaultTreeAdapterTypes,
  type ParserError,
  type TreeAdapter,
} from 'parse5';

import {
  domCreateElement,
  domCreateTextNode,
  domDocumentBody,
} from './html-dom.internal';
import {
  getHtmlByteLength,
  MATHML_FIRST_CHILD_DRAWN,
  resolveTextParseLimits,
} from './htmlLimits.internal';
import {
  decideHtmlAttribute,
  decideHtmlElement,
  type HtmlMathmlPlace,
  type HtmlUnsafeRemoval,
} from './htmlSafety';
import { inlineStyleSheetsInTree } from './htmlStyleInlineCore.internal';
import type {
  HtmlDiagnostic,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlSourceLocation,
  HtmlWarningDiagnostic,
} from './types';

type AstNode = DefaultTreeAdapterTypes.Node;
type AstChild = DefaultTreeAdapterTypes.ChildNode;
type AstEl = DefaultTreeAdapterTypes.Element;
type AstParent = DefaultTreeAdapterTypes.ParentNode;

const kidsOf = (node: AstParent) => defaultTreeAdapter.getChildNodes(node);
const isEl = (node: AstNode): node is AstEl =>
  defaultTreeAdapter.isElementNode(node);
const isTxt = (node: AstNode): node is DefaultTreeAdapterTypes.TextNode =>
  defaultTreeAdapter.isTextNode(node);

const inlineHtmlAstStyleSheets = (
  tree: AstParent,
  limits?: Partial<HtmlParseLimits>
) => {
  const prevByEl = new Map<AstEl, AstEl | null>();
  return inlineStyleSheetsInTree<AstParent, AstEl>(
    tree,
    {
      forEachChildElement: (p, visit) => {
        for (const c of kidsOf(p)) if (isEl(c)) visit(c);
      },
      getAttr: (n, name) => n.attrs.find((a) => a.name === name)?.value,
      getParent: (n) =>
        n.parentNode && isEl(n.parentNode) ? n.parentNode : null,
      getPreviousElementSibling: (n) => prevByEl.get(n) ?? null,
      getStyleText: (n) =>
        kidsOf(n)
          .map((c) => (isTxt(c) ? c.value : ''))
          .join(''),
      getTagName: (n) => n.tagName.toLowerCase(),
      isHtmlElement: (n) => n.namespaceURI === html.NS.HTML,
      onElementVisited: (c, prev) => {
        prevByEl.set(c, prev);
      },
      setStyle: (n, value) => {
        const cur = n.attrs.find((a) => a.name === 'style');
        if (cur) cur.value = value;
        else n.attrs.push({ name: 'style', value });
      },
    },
    limits
  );
};

class HtmlParseLimitExceededError extends Error {
  readonly actual: number;
  readonly limit: 'maxDepth' | 'maxNodes';
  readonly maximum: number;
  constructor(limit: 'maxDepth' | 'maxNodes', maximum: number, actual: number) {
    super(`HTML ${limit} limit ${maximum} was exceeded by ${actual}.`);
    this.name = 'HtmlParseLimitExceededError';
    this.actual = actual;
    this.limit = limit;
    this.maximum = maximum;
  }
}

export type ParsedHtmlAst = Readonly<{
  diagnostics: readonly HtmlWarningDiagnostic[];
  nodes: readonly AstChild[];
  rootStyle?: string;
}>;
export type HtmlAstParseResult =
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>
  | Readonly<{ ast: ParsedHtmlAst; ok: true }>;

export const getHtmlAstPlainText = (ast: ParsedHtmlAst): string | null => {
  let text = '';
  for (const node of ast.nodes) {
    if (!isTxt(node)) return null;
    text += node.value;
  }
  return text;
};

const sliceLoc = (
  source: string,
  start: number,
  end: number,
  tag?: string
) => ({
  endCodeUnit: end,
  excerpt: source.slice(start, Math.min(end, start + 160)),
  kind: 'source' as const,
  startCodeUnit: start,
  ...(tag ? { tag } : {}),
});

const sourceLocation = (source: string, node: AstNode): HtmlSourceLocation => {
  const loc = defaultTreeAdapter.getNodeSourceCodeLocation(node);
  const tag = isEl(node) ? node.tagName.toLowerCase() : undefined;
  return loc &&
    typeof loc.startOffset === 'number' &&
    typeof loc.endOffset === 'number'
    ? sliceLoc(source, loc.startOffset, loc.endOffset, tag)
    : { kind: 'tree', path: [], ...(tag ? { tag } : {}) };
};

const limitError = (
  limit: keyof HtmlParseLimits,
  maximum: number,
  actual: number
): HtmlAstParseResult => ({
  diagnostics: [
    {
      actual,
      code: 'html-limit-exceeded',
      limit,
      maximum,
      message: `HTML ${limit} limit ${maximum} was exceeded by ${actual}.`,
      severity: 'error',
    },
  ],
  ok: false,
});

const createCountingTreeAdapter = (
  limits: HtmlParseLimits
): TreeAdapter<DefaultTreeAdapterMap> => {
  const depths = new WeakMap<object, number>();
  const nodes = new WeakSet<object>();
  let count = 0;
  const reg = <T extends AstNode>(n: T): T => {
    if (nodes.has(n)) return n;
    nodes.add(n);
    count += 1;
    if (count > limits.maxNodes) {
      throw new HtmlParseLimitExceededError('maxNodes', limits.maxNodes, count);
    }
    return n;
  };
  const attach = (n: AstNode, d: number): void => {
    reg(n);
    if (d > limits.maxDepth) {
      throw new HtmlParseLimitExceededError('maxDepth', limits.maxDepth, d);
    }
    depths.set(n, d);
    if ('childNodes' in n) for (const c of kidsOf(n)) attach(c, d + 1);
    if (isEl(n) && n.tagName === 'template' && 'content' in n) {
      attach(defaultTreeAdapter.getTemplateContent(n), d + 1);
    }
  };
  const cd = (p: AstParent) => (depths.get(p) ?? 0) + 1;
  return {
    ...defaultTreeAdapter,
    appendChild: (p, n) => {
      defaultTreeAdapter.appendChild(p, n);
      attach(n, cd(p));
    },
    createCommentNode: (d) => reg(defaultTreeAdapter.createCommentNode(d)),
    createDocument: () => {
      const doc = reg(defaultTreeAdapter.createDocument());
      depths.set(doc, 0);
      return doc;
    },
    createDocumentFragment: () => {
      const f = reg(defaultTreeAdapter.createDocumentFragment());
      depths.set(f, 0);
      return f;
    },
    createElement: (t, ns, a) =>
      reg(defaultTreeAdapter.createElement(t, ns, a)),
    createTextNode: (v) => reg(defaultTreeAdapter.createTextNode(v)),
    detachNode: (n) => {
      defaultTreeAdapter.detachNode(n);
      depths.delete(n);
    },
    insertBefore: (p, n, ref) => {
      defaultTreeAdapter.insertBefore(p, n, ref);
      attach(n, cd(p));
    },
    insertText: (p, v) => {
      const prev = kidsOf(p).length;
      defaultTreeAdapter.insertText(p, v);
      const ks = kidsOf(p);
      if (ks.length > prev) attach(ks.at(-1) as AstNode, cd(p));
    },
    insertTextBefore: (p, v, ref) => {
      const prev = kidsOf(p).length;
      defaultTreeAdapter.insertTextBefore(p, v, ref);
      const ks = kidsOf(p);
      if (ks.length > prev) attach(ks[ks.indexOf(ref) - 1], cd(p));
    },
    setDocumentType: (doc, name, pub, sys) => {
      defaultTreeAdapter.setDocumentType(doc, name, pub, sys);
      const dt = kidsOf(doc).find((n) =>
        defaultTreeAdapter.isDocumentTypeNode(n)
      );
      if (dt) attach(dt, cd(doc));
    },
    setTemplateContent: (tpl, content) => {
      defaultTreeAdapter.setTemplateContent(tpl, content);
      attach(content, cd(tpl));
    },
  };
};

const isAriaHidden = (node: AstEl) => {
  for (let cur: AstNode | null = node; cur && isEl(cur); cur = cur.parentNode) {
    if (
      cur.attrs.some(
        ({ name, value }) =>
          name === 'aria-hidden' && value.trim().toLowerCase() === 'true'
      )
    ) {
      return true;
    }
  }
  return false;
};

const unsafeDiag = (
  source: string,
  node: AstNode,
  r: HtmlUnsafeRemoval
): HtmlWarningDiagnostic => ({
  ...r,
  code: 'html-unsafe-content',
  severity: 'warning',
  source: sourceLocation(source, node),
});

const XML_START =
  ':A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD';
const VALID_DOM_NAME = new RegExp(
  `^[${XML_START}][${XML_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*$`
);

const applySafetyPolicy = (
  source: string,
  parent: AstParent,
  removals: HtmlWarningDiagnostic[],
  mathml?: HtmlMathmlPlace,
  allowUploadBlobs = false
) => {
  const children = kidsOf(parent);
  const kept: AstChild[] = [];
  const hidesLater =
    mathml !== undefined &&
    mathml !== 'outside' &&
    isEl(parent) &&
    parent.namespaceURI === html.NS.MATHML &&
    MATHML_FIRST_CHILD_DRAWN.has(parent.tagName);
  let firstEl = true;
  for (const node of children) {
    if (defaultTreeAdapter.isCommentNode(node)) continue;
    if (!isEl(node)) {
      kept.push(node);
      continue;
    }
    const tag = node.tagName.toLowerCase();
    const place = hidesLater && !firstEl ? 'hidden' : mathml;
    firstEl = false;
    const removal = decideHtmlElement(
      node.namespaceURI,
      tag,
      () => isAriaHidden(node),
      place
    );
    if (removal) {
      removals.push(unsafeDiag(source, node, removal));
      continue;
    }
    if (!VALID_DOM_NAME.test(node.tagName)) {
      applySafetyPolicy(source, node, removals, place, allowUploadBlobs);
      removals.push({
        action: 'unwrapped',
        code: 'html-unsupported-content',
        impact: 'lossy',
        kind: 'element',
        message: `HTML element <${tag}> is not supported by the installed plugins.`,
        owner: 'core:html',
        phase: 'parse',
        severity: 'warning',
        source: sourceLocation(source, node),
      });
      for (const c of kidsOf(node)) {
        c.parentNode = parent;
        kept.push(c);
      }
      continue;
    }
    const readAsMathml =
      node.namespaceURI === html.NS.MATHML ||
      place === 'inside' ||
      place === 'hidden';
    let removedSrc = false;
    const nextAttrs: typeof node.attrs = [];
    for (const attr of node.attrs) {
      const d = decideHtmlAttribute(
        tag,
        attr.name,
        attr.value,
        readAsMathml,
        allowUploadBlobs
      );
      if (d && 'removal' in d) {
        removals.push(unsafeDiag(source, node, d.removal));
        if (d.safeStyle) {
          attr.value = d.safeStyle;
          nextAttrs.push(attr);
          continue;
        }
        removedSrc ||= attr.name.toLowerCase() === 'src';
        continue;
      }
      if (!VALID_DOM_NAME.test(attr.name)) {
        removals.push({
          action: 'dropped',
          code: 'html-unsupported-content',
          impact: 'lossy',
          kind: 'attribute',
          message: `HTML attribute "${attr.name}" on <${tag}> is not a valid DOM attribute name and was dropped.`,
          owner: 'core:html',
          phase: 'parse',
          severity: 'warning',
          source: sourceLocation(source, node),
        });
        continue;
      }
      if (d) attr.value = d.value;
      nextAttrs.push(attr);
    }
    node.attrs = nextAttrs;
    if (removedSrc && tag === 'img') {
      const alt = node.attrs.find(({ name }) => name === 'alt')?.value;
      if (alt) {
        const t = defaultTreeAdapter.createTextNode(alt);
        t.parentNode = parent;
        kept.push(t);
      }
      continue;
    }
    if (removedSrc && tag === 'iframe') continue;
    kept.push(node);
    applySafetyPolicy(
      source,
      node,
      removals,
      place === 'outside' && readAsMathml ? 'inside' : place,
      allowUploadBlobs
    );
    if (tag === 'template') {
      applySafetyPolicy(
        source,
        defaultTreeAdapter.getTemplateContent(
          node as DefaultTreeAdapterTypes.Template
        ),
        removals,
        undefined,
        allowUploadBlobs
      );
    }
  }
  children.splice(0, children.length, ...kept);
};

const walkEls = (
  node: AstParent,
  fn: (el: AstEl) => boolean | void
): boolean => {
  for (const c of kidsOf(node)) {
    if (isEl(c) && (fn(c) === true || walkEls(c, fn))) return true;
  }
  return false;
};

export const parseHtmlAst = (
  source: string,
  kind: 'document' | 'slice',
  {
    admitsMathml = false,
    allowUploadBlobs = false,
    limits: limitOverrides,
    skipMaxBytes = false,
  }: Readonly<{
    admitsMathml?: boolean;
    allowUploadBlobs?: boolean;
    limits?: Partial<HtmlParseLimits>;
    skipMaxBytes?: boolean;
  }> = {}
): HtmlAstParseResult => {
  const limits = resolveTextParseLimits('HTML', limitOverrides);
  if (!skipMaxBytes) {
    const bytes = getHtmlByteLength(source);
    if (bytes > limits.maxBytes) {
      return limitError('maxBytes', limits.maxBytes, bytes);
    }
  }
  const diagnostics: HtmlWarningDiagnostic[] = [];
  const onParseError = (error: ParserError) => {
    if (error.code === ErrorCodes.missingDoctype) return;
    const loc =
      typeof error.startOffset === 'number' &&
      typeof error.endOffset === 'number'
        ? sliceLoc(source, error.startOffset, error.endOffset)
        : undefined;
    diagnostics.push({
      code: 'html-parser-recovery',
      impact: 'lossless',
      message: `The HTML parser recovered from ${error.code}.`,
      parserCode: error.code,
      severity: 'warning',
      ...(loc ? { source: loc } : {}),
    });
  };
  try {
    const opts = {
      onParseError,
      sourceCodeLocationInfo: true,
      treeAdapter: createCountingTreeAdapter(limits),
    };
    const tree =
      kind === 'document' ? parse(source, opts) : parseFragment(source, opts);
    const removals: HtmlWarningDiagnostic[] = [];
    inlineHtmlAstStyleSheets(tree, limits);
    applySafetyPolicy(
      source,
      tree,
      removals,
      admitsMathml ? 'outside' : undefined,
      allowUploadBlobs
    );
    const sourceDiagnostics = [...removals, ...diagnostics];
    let nodes: readonly AstChild[] = kidsOf(tree);
    let rootStyle: string | undefined;
    if (kind === 'document') {
      const roots: AstEl[] = [];
      let body: AstEl | undefined;
      walkEls(tree, (el) => {
        if (!body && el.tagName === 'body') body = el;
        if (
          el.attrs.some(
            ({ name, value }) => name === 'data-editor' && value === 'true'
          )
        ) {
          roots.push(el);
        }
      });
      if (roots.length > 1) {
        return {
          diagnostics: [
            {
              code: 'html-multiple-editor-roots',
              count: roots.length,
              message: `HTML contains ${roots.length} elements marked data-editor="true".`,
              severity: 'error',
            },
            ...sourceDiagnostics,
          ],
          ok: false,
        };
      }
      const root = roots[0] ?? body;
      rootStyle = root?.attrs.find(({ name }) => name === 'style')?.value;
      if (root) nodes = kidsOf(root);
    }
    return {
      ast: {
        diagnostics: sourceDiagnostics,
        nodes: [...nodes],
        ...(rootStyle ? { rootStyle } : {}),
      },
      ok: true,
    };
  } catch (error) {
    if (error instanceof HtmlParseLimitExceededError) {
      return limitError(error.limit, error.maximum, error.actual);
    }
    return {
      diagnostics: [
        {
          code: 'html-invalid-source',
          message:
            error instanceof Error ? error.message : 'HTML parsing failed.',
          reason: 'parser-failure',
          severity: 'error',
        },
      ],
      ok: false,
    };
  }
};

const materializeNode = (
  node: AstChild,
  doc: Document
): globalThis.Node | null => {
  if (isTxt(node)) return domCreateTextNode(doc, node.value);
  if (!isEl(node) || !VALID_DOM_NAME.test(node.tagName)) return null;
  let el: Element;
  try {
    el = domCreateElement(doc, node.tagName === 'form' ? 'div' : node.tagName);
  } catch {
    return null;
  }
  for (const { name, value } of node.attrs) {
    if (
      !VALID_DOM_NAME.test(name) ||
      ((node.tagName === 'img' || node.tagName === 'iframe') &&
        name.toLowerCase() === 'name')
    ) {
      continue;
    }
    try {
      el.setAttribute(name, value);
    } catch {
      // skip host-rejected attribute names
    }
  }
  const isTpl = node.tagName === 'template';
  const target =
    isTpl && 'content' in el ? (el as HTMLTemplateElement).content : el;
  for (const c of kidsOf(
    isTpl
      ? defaultTreeAdapter.getTemplateContent(
          node as DefaultTreeAdapterTypes.Template
        )
      : node
  )) {
    const m = materializeNode(c, doc);
    if (m) target.append(m);
  }
  return el;
};

export const materializeHtmlAst = (
  ast: ParsedHtmlAst,
  doc: Document
): Element => {
  const root = domDocumentBody(doc);
  if (!root) throw new Error('HTML DOM adapter must provide a document body.');
  root.replaceChildren();
  if (ast.rootStyle) root.setAttribute('style', ast.rootStyle);
  else root.removeAttribute('style');
  for (const node of ast.nodes) {
    const m = materializeNode(node, doc);
    if (m) root.append(m);
  }
  return root;
};
