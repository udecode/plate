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
import { inlineHtmlAstStyleSheets } from './htmlStyleInline.internal';
import type {
  HtmlDiagnostic,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlSourceLocation,
  HtmlWarningDiagnostic,
} from './types';

type HtmlAstNode = DefaultTreeAdapterTypes.Node;
type HtmlAstChildNode = DefaultTreeAdapterTypes.ChildNode;
type HtmlAstElement = DefaultTreeAdapterTypes.Element;
type HtmlAstParentNode = DefaultTreeAdapterTypes.ParentNode;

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
  nodes: readonly HtmlAstChildNode[];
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
    if (!defaultTreeAdapter.isTextNode(node)) return null;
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

const sourceLocation = (
  source: string,
  node: HtmlAstNode
): HtmlSourceLocation => {
  const loc = defaultTreeAdapter.getNodeSourceCodeLocation(node);
  const tag = defaultTreeAdapter.isElementNode(node)
    ? node.tagName.toLowerCase()
    : undefined;
  return loc &&
    typeof loc.startOffset === 'number' &&
    typeof loc.endOffset === 'number'
    ? sliceLoc(source, loc.startOffset, loc.endOffset, tag)
    : { kind: 'tree', path: [], ...(tag ? { tag } : {}) };
};

const parserLocation = (
  source: string,
  error: ParserError
): HtmlSourceLocation | undefined =>
  typeof error.startOffset === 'number' && typeof error.endOffset === 'number'
    ? sliceLoc(source, error.startOffset, error.endOffset)
    : undefined;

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

const getChildNodes = (node: HtmlAstParentNode) =>
  defaultTreeAdapter.getChildNodes(node);

const createCountingTreeAdapter = (
  limits: HtmlParseLimits
): TreeAdapter<DefaultTreeAdapterMap> => {
  const depths = new WeakMap<object, number>();
  const nodes = new WeakSet<object>();
  let nodeCount = 0;
  const register = <T extends HtmlAstNode>(node: T): T => {
    if (nodes.has(node)) return node;
    nodes.add(node);
    nodeCount += 1;
    if (nodeCount > limits.maxNodes) {
      throw new HtmlParseLimitExceededError(
        'maxNodes',
        limits.maxNodes,
        nodeCount
      );
    }
    return node;
  };
  const attach = (node: HtmlAstNode, depth: number): void => {
    register(node);
    if (depth > limits.maxDepth) {
      throw new HtmlParseLimitExceededError('maxDepth', limits.maxDepth, depth);
    }
    depths.set(node, depth);
    if ('childNodes' in node) {
      for (const c of getChildNodes(node)) attach(c, depth + 1);
    }
    if (
      defaultTreeAdapter.isElementNode(node) &&
      node.tagName === 'template' &&
      'content' in node
    ) {
      attach(defaultTreeAdapter.getTemplateContent(node), depth + 1);
    }
  };
  const childDepth = (parent: HtmlAstParentNode) =>
    (depths.get(parent) ?? 0) + 1;
  return {
    ...defaultTreeAdapter,
    appendChild: (parent, node) => {
      defaultTreeAdapter.appendChild(parent, node);
      attach(node, childDepth(parent));
    },
    createCommentNode: (data) =>
      register(defaultTreeAdapter.createCommentNode(data)),
    createDocument: () => {
      const doc = register(defaultTreeAdapter.createDocument());
      depths.set(doc, 0);
      return doc;
    },
    createDocumentFragment: () => {
      const frag = register(defaultTreeAdapter.createDocumentFragment());
      depths.set(frag, 0);
      return frag;
    },
    createElement: (tag, ns, attrs) =>
      register(defaultTreeAdapter.createElement(tag, ns, attrs)),
    createTextNode: (v) => register(defaultTreeAdapter.createTextNode(v)),
    detachNode: (node) => {
      defaultTreeAdapter.detachNode(node);
      depths.delete(node);
    },
    insertBefore: (parent, node, ref) => {
      defaultTreeAdapter.insertBefore(parent, node, ref);
      attach(node, childDepth(parent));
    },
    insertText: (parent, value) => {
      const prev = getChildNodes(parent).length;
      defaultTreeAdapter.insertText(parent, value);
      const kids = getChildNodes(parent);
      if (kids.length > prev) {
        attach(kids.at(-1) as HtmlAstNode, childDepth(parent));
      }
    },
    insertTextBefore: (parent, value, ref) => {
      const prev = getChildNodes(parent).length;
      defaultTreeAdapter.insertTextBefore(parent, value, ref);
      const kids = getChildNodes(parent);
      if (kids.length > prev) {
        attach(kids[kids.indexOf(ref) - 1], childDepth(parent));
      }
    },
    setDocumentType: (doc, name, pub, sys) => {
      defaultTreeAdapter.setDocumentType(doc, name, pub, sys);
      const dt = getChildNodes(doc).find((n) =>
        defaultTreeAdapter.isDocumentTypeNode(n)
      );
      if (dt) attach(dt, childDepth(doc));
    },
    setTemplateContent: (tpl, content) => {
      defaultTreeAdapter.setTemplateContent(tpl, content);
      attach(content, childDepth(tpl));
    },
  };
};

const isAriaHidden = (node: HtmlAstElement) => {
  for (
    let cur: HtmlAstNode | null = node;
    cur && defaultTreeAdapter.isElementNode(cur);
    cur = cur.parentNode
  ) {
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

const unsafeDiagnostic = (
  source: string,
  node: HtmlAstNode,
  { action, impact, kind, message }: HtmlUnsafeRemoval
): HtmlWarningDiagnostic => ({
  action,
  code: 'html-unsafe-content',
  impact,
  kind,
  message,
  severity: 'warning',
  source: sourceLocation(source, node),
});

const XML_NAME_START =
  ':A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD';
const VALID_DOM_NAME = new RegExp(
  `^[${XML_NAME_START}][${XML_NAME_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*$`
);

const applySafetyPolicy = (
  source: string,
  parent: HtmlAstParentNode,
  removals: HtmlWarningDiagnostic[],
  mathml?: HtmlMathmlPlace
) => {
  const children = getChildNodes(parent);
  const kept: HtmlAstChildNode[] = [];
  const hidesLater =
    mathml !== undefined &&
    mathml !== 'outside' &&
    defaultTreeAdapter.isElementNode(parent) &&
    parent.namespaceURI === html.NS.MATHML &&
    MATHML_FIRST_CHILD_DRAWN.has(parent.tagName);
  let firstEl = true;

  for (const node of children) {
    if (defaultTreeAdapter.isCommentNode(node)) continue;
    if (!defaultTreeAdapter.isElementNode(node)) {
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
      removals.push(unsafeDiagnostic(source, node, removal));
      continue;
    }
    if (!VALID_DOM_NAME.test(node.tagName)) {
      applySafetyPolicy(source, node, removals, place);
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
      for (const child of getChildNodes(node)) {
        child.parentNode = parent;
        kept.push(child);
      }
      continue;
    }
    const attributes = node.attrs;
    const readAsMathml =
      node.namespaceURI === html.NS.MATHML ||
      place === 'inside' ||
      place === 'hidden';
    let removedSource = false;
    node.attrs = [];
    for (const attribute of attributes) {
      const decision = decideHtmlAttribute(
        tag,
        attribute.name,
        attribute.value,
        readAsMathml
      );
      if (decision && 'removal' in decision) {
        removals.push(unsafeDiagnostic(source, node, decision.removal));
        removedSource ||= attribute.name.toLowerCase() === 'src';
        continue;
      }
      if (!VALID_DOM_NAME.test(attribute.name)) {
        removals.push({
          action: 'dropped',
          code: 'html-unsupported-content',
          impact: 'lossy',
          kind: 'attribute',
          message: `HTML attribute "${attribute.name}" on <${tag}> is not a valid DOM attribute name and was dropped.`,
          owner: 'core:html',
          phase: 'parse',
          severity: 'warning',
          source: sourceLocation(source, node),
        });
        continue;
      }
      if (decision) attribute.value = decision.value;
      node.attrs.push(attribute);
    }
    if (removedSource && tag === 'img') {
      const alt = node.attrs.find(({ name }) => name === 'alt')?.value;
      if (alt) {
        const text = defaultTreeAdapter.createTextNode(alt);
        text.parentNode = parent;
        kept.push(text);
      }
      continue;
    }
    kept.push(node);
    applySafetyPolicy(
      source,
      node,
      removals,
      place === 'outside' && readAsMathml ? 'inside' : place
    );
    if (tag === 'template') {
      applySafetyPolicy(
        source,
        defaultTreeAdapter.getTemplateContent(
          node as DefaultTreeAdapterTypes.Template
        ),
        removals
      );
    }
  }
  children.length = 0;
  for (const node of kept) children.push(node);
};

const findBody = (node: HtmlAstParentNode): HtmlAstElement | undefined => {
  for (const child of getChildNodes(node)) {
    if (!defaultTreeAdapter.isElementNode(child)) continue;
    if (child.tagName === 'body') return child;
    const nested = findBody(child);
    if (nested) return nested;
  }
  return undefined;
};

const findEditorRoots = (node: HtmlAstParentNode, roots: HtmlAstElement[]) => {
  for (const child of getChildNodes(node)) {
    if (!defaultTreeAdapter.isElementNode(child)) continue;
    if (
      child.attrs.some(
        ({ name, value }) => name === 'data-editor' && value === 'true'
      )
    ) {
      roots.push(child);
    }
    findEditorRoots(child, roots);
  }
};

export const parseHtmlAst = (
  source: string,
  kind: 'document' | 'slice',
  {
    admitsMathml = false,
    limits: limitOverrides,
    skipMaxBytes = false,
  }: Readonly<{
    admitsMathml?: boolean;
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
    const loc = parserLocation(source, error);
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
      admitsMathml ? 'outside' : undefined
    );
    const sourceDiagnostics = [...removals, ...diagnostics];
    let nodes: readonly HtmlAstChildNode[];
    let rootStyle: string | undefined;

    if (kind === 'document') {
      const roots: HtmlAstElement[] = [];
      findEditorRoots(tree, roots);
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
      const root = roots[0] ?? findBody(tree);
      rootStyle = root?.attrs.find(({ name }) => name === 'style')?.value;
      nodes = root ? getChildNodes(root) : getChildNodes(tree);
    } else {
      nodes = getChildNodes(tree);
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
  node: HtmlAstChildNode,
  ownerDocument: Document
): globalThis.Node | null => {
  if (defaultTreeAdapter.isTextNode(node)) {
    return domCreateTextNode(ownerDocument, node.value);
  }
  if (
    !defaultTreeAdapter.isElementNode(node) ||
    !VALID_DOM_NAME.test(node.tagName)
  ) {
    return null;
  }
  let element: Element;
  try {
    element = domCreateElement(
      ownerDocument,
      node.tagName === 'form' ? 'div' : node.tagName
    );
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
      element.setAttribute(name, value);
    } catch {
      // Skip attribute names rejected by the host DOM engine.
    }
  }
  const target =
    node.tagName === 'template' && 'content' in element
      ? (element as HTMLTemplateElement).content
      : element;
  const children =
    node.tagName === 'template'
      ? getChildNodes(
          defaultTreeAdapter.getTemplateContent(
            node as DefaultTreeAdapterTypes.Template
          )
        )
      : getChildNodes(node);
  for (const child of children) {
    const m = materializeNode(child, ownerDocument);
    if (m) target.append(m);
  }
  return element;
};

export const materializeHtmlAst = (
  ast: ParsedHtmlAst,
  ownerDocument: Document
): Element => {
  const root = domDocumentBody(ownerDocument);
  if (!root) throw new Error('HTML DOM adapter must provide a document body.');
  root.replaceChildren();
  if (ast.rootStyle) root.setAttribute('style', ast.rootStyle);
  else root.removeAttribute('style');
  for (const node of ast.nodes) {
    const m = materializeNode(node, ownerDocument);
    if (m) root.append(m);
  }
  return root;
};
