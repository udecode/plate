import { projectAuthoredDocument } from '../authored/projection';
import {
  cloneValue,
  compileHtmlToNodes,
  definePlugin,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
  renderNodeToHtml,
} from '../core';
import type {
  HtmlApi,
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlEditorParseOptions,
  HtmlEditorSerializeOptions,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
  HtmlWarningDiagnostic,
} from './types';

export { compileHtmlToNodes };

const UTF8_ENCODER = new TextEncoder();

function isEditorMetadataNodeProp(key: string): boolean {
  return (
    key === 'comment' ||
    key.startsWith('comment_') ||
    key === 'suggestion' ||
    key.startsWith('suggestion_') ||
    key === 'authored' ||
    key.startsWith('authored_')
  );
}

function stripEditorMetadataFromNodes(
  nodes: readonly Descendant[]
): Descendant[] {
  return nodes.map((node) => {
    const cleaned: Record<string, unknown> = {};
    for (const key of Object.keys(node)) {
      if (!isSafeObjectKey(key) || isEditorMetadataNodeProp(key)) continue;
      if (key === 'children') continue;
      cleaned[key] = cloneValue((node as Record<string, unknown>)[key]);
    }
    if (isElementNode(node)) {
      cleaned.children = stripEditorMetadataFromNodes(node.children);
    }
    return cleaned as unknown as Descendant;
  });
}

function isStrippedHtmlAttrName(lowerName: string): boolean {
  return (
    lowerName === 'data-comment' ||
    lowerName.startsWith('data-comment-') ||
    lowerName === 'data-suggestion' ||
    lowerName.startsWith('data-suggestion-') ||
    lowerName === 'data-authored' ||
    lowerName.startsWith('data-authored-') ||
    lowerName === 'data-node-key' ||
    lowerName === 'data-node-type' ||
    lowerName.startsWith('data-editor-') ||
    lowerName.startsWith('data-widget-')
  );
}

function stripEditorAttrsFromTag(tagBody: string): string {
  const n = tagBody.length;
  let i = 0;
  while (i < n && tagBody.charCodeAt(i) > 32 && tagBody[i] !== '/') i += 1;
  let out = tagBody.slice(0, i);

  while (i < n) {
    const wsStart = i;
    while (i < n && tagBody.charCodeAt(i) <= 32) i += 1;
    if (i >= n) break;
    if (tagBody[i] === '/') {
      out += tagBody.slice(wsStart);
      break;
    }
    const nameStart = i;
    while (
      i < n &&
      tagBody.charCodeAt(i) > 32 &&
      tagBody[i] !== '=' &&
      tagBody[i] !== '/'
    ) {
      i += 1;
    }
    const attrName = tagBody.slice(nameStart, i);
    while (i < n && tagBody.charCodeAt(i) <= 32) i += 1;
    if (i < n && tagBody[i] === '=') {
      i += 1;
      while (i < n && tagBody.charCodeAt(i) <= 32) i += 1;
      if (i < n && (tagBody[i] === '"' || tagBody[i] === "'")) {
        const quote = tagBody[i];
        i += 1;
        const closeQuote = tagBody.indexOf(quote, i);
        i = closeQuote === -1 ? n : closeQuote + 1;
      } else {
        while (i < n && tagBody.charCodeAt(i) > 32 && tagBody[i] !== '/') {
          i += 1;
        }
      }
    }
    if (!isStrippedHtmlAttrName(attrName.toLowerCase())) {
      out += tagBody.slice(wsStart, i);
    }
  }
  return out;
}

function stripEditorAttrsFromHtml(html: string): string {
  if (!html.includes('data-')) return html;
  const n = html.length;
  let out = '';
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    if (lt > i) out += html.slice(i, lt);
    const gt = html.indexOf('>', lt + 1);
    if (gt === -1) {
      out += html.slice(lt);
      break;
    }
    const nextChar = html[lt + 1];
    if (nextChar === '/' || nextChar === '!' || nextChar === '?') {
      out += html.slice(lt, gt + 1);
    } else {
      const inner = html.slice(lt + 1, gt);
      out += inner.includes('data-')
        ? `<${stripEditorAttrsFromTag(inner)}>`
        : html.slice(lt, gt + 1);
    }
    i = gt + 1;
  }
  return out;
}

function resolveHtmlNodes(
  source: DocumentValue | readonly Descendant[],
  options?: {
    readonly includeEditorAttrs?: boolean;
    readonly projection?: 'accepted' | 'proposed';
  }
): readonly Descendant[] {
  let nodes: readonly Descendant[];
  if (
    options?.projection === 'accepted' ||
    options?.projection === 'proposed'
  ) {
    const doc: DocumentValue = Array.isArray(source)
      ? { children: source }
      : (source as DocumentValue);
    nodes = projectAuthoredDocument(doc, {
      projection: options.projection,
    }).document.children;
  } else {
    nodes = Array.isArray(source) ? source : (source as DocumentValue).children;
  }

  return options?.includeEditorAttrs === true
    ? nodes
    : stripEditorMetadataFromNodes(nodes);
}

export function serializeNodesToHtml(
  source: DocumentValue | readonly Descendant[],
  options?: {
    readonly includeEditorAttrs?: boolean;
    readonly projection?: 'accepted' | 'proposed';
  }
): string {
  const includeEditorAttrs = options?.includeEditorAttrs === true;
  const nodes = resolveHtmlNodes(source, options);
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    out += renderNodeToHtml(nodes[i], [i], { includeEditorAttrs });
  }
  return includeEditorAttrs ? out : stripEditorAttrsFromHtml(out);
}

function resolveHtmlLimit(
  options: HtmlParseOptions | undefined,
  key: keyof HtmlParseLimits
): number | undefined {
  const nested = options?.limits?.[key];
  const direct = (options as Partial<HtmlParseLimits> | undefined)?.[key];
  const raw = nested ?? direct;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return Math.max(0, Math.floor(raw));
}

function measureHtmlTreeStats(
  nodes: readonly Descendant[],
  depth = 1
): { readonly maxDepth: number; readonly nodeCount: number } {
  let maxDepth = 0;
  let nodeCount = 0;
  for (const node of nodes) {
    nodeCount += 1;
    if (depth > maxDepth) maxDepth = depth;
    if (isElementNode(node) && node.children.length > 0) {
      const { maxDepth: childDepth, nodeCount: childCount } =
        measureHtmlTreeStats(node.children, depth + 1);
      nodeCount += childCount;
      if (childDepth > maxDepth) maxDepth = childDepth;
    }
  }
  return { maxDepth, nodeCount };
}

const UNSAFE_HTML_TAG_RE = /<\s*(?:script|style|iframe|object|embed)\b/i;
const UNSAFE_HTML_ATTR_RE =
  /\s(?:on[a-z]+\s*=|(?:href|src)\s*=\s*["']?\s*(?:javascript|vbscript):)/i;

function parseHtmlNodesBounded(
  source: string,
  options?: HtmlParseOptions
):
  | {
      readonly diagnostics: readonly HtmlWarningDiagnostic[];
      readonly nodes: Descendant[];
      readonly ok: true;
    }
  | {
      readonly diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      readonly ok: false;
    } {
  const maxBytes = resolveHtmlLimit(options, 'maxBytes');
  if (maxBytes !== undefined) {
    const actualBytes = UTF8_ENCODER.encode(source).byteLength;
    if (actualBytes > maxBytes) {
      const err: HtmlErrorDiagnostic = {
        actual: actualBytes,
        code: 'html-limit-exceeded',
        limit: 'maxBytes',
        maximum: maxBytes,
        message: `HTML input size (${actualBytes} bytes) exceeds maxBytes (${maxBytes}).`,
        severity: 'error',
      };
      return { diagnostics: Object.freeze([err] as const), ok: false };
    }
  }

  const lossPolicy = options?.lossPolicy ?? 'allow';
  const warnings: HtmlWarningDiagnostic[] = [];
  const errors: HtmlErrorDiagnostic[] = [];

  if (UNSAFE_HTML_TAG_RE.test(source)) {
    if (lossPolicy === 'reject') {
      errors.push({
        action: 'removed',
        code: 'html-unsafe-content',
        impact: 'lossy',
        kind: 'element',
        message: 'Unsafe HTML element removed during parsing.',
        severity: 'error',
      });
    } else {
      warnings.push({
        action: 'removed',
        code: 'html-unsafe-content',
        impact: 'lossy',
        kind: 'element',
        message: 'Unsafe HTML element removed during parsing.',
        severity: 'warning',
      });
    }
  }
  if (UNSAFE_HTML_ATTR_RE.test(source)) {
    if (lossPolicy === 'reject') {
      errors.push({
        action: 'removed',
        code: 'html-unsafe-content',
        impact: 'lossy',
        kind: 'attribute',
        message: 'Unsafe HTML attribute or URL removed during parsing.',
        severity: 'error',
      });
    } else {
      warnings.push({
        action: 'removed',
        code: 'html-unsafe-content',
        impact: 'lossy',
        kind: 'attribute',
        message: 'Unsafe HTML attribute or URL removed during parsing.',
        severity: 'warning',
      });
    }
  }

  if (errors.length > 0) {
    return {
      diagnostics: Object.freeze([
        errors[0],
        ...errors.slice(1),
        ...warnings,
      ] as const),
      ok: false,
    };
  }

  const nodes = compileHtmlToNodes(source);
  const maxDepth = resolveHtmlLimit(options, 'maxDepth');
  const maxNodes = resolveHtmlLimit(options, 'maxNodes');
  if (maxDepth !== undefined || maxNodes !== undefined) {
    const stats = measureHtmlTreeStats(nodes);
    if (maxDepth !== undefined && stats.maxDepth > maxDepth) {
      const err: HtmlErrorDiagnostic = {
        actual: stats.maxDepth,
        code: 'html-limit-exceeded',
        limit: 'maxDepth',
        maximum: maxDepth,
        message: `HTML tree depth (${stats.maxDepth}) exceeds maxDepth (${maxDepth}).`,
        severity: 'error',
      };
      return {
        diagnostics: Object.freeze([err, ...warnings] as const),
        ok: false,
      };
    }
    if (maxNodes !== undefined && stats.nodeCount > maxNodes) {
      const err: HtmlErrorDiagnostic = {
        actual: stats.nodeCount,
        code: 'html-limit-exceeded',
        limit: 'maxNodes',
        maximum: maxNodes,
        message: `HTML node count (${stats.nodeCount}) exceeds maxNodes (${maxNodes}).`,
        severity: 'error',
      };
      return {
        diagnostics: Object.freeze([err, ...warnings] as const),
        ok: false,
      };
    }
  }

  return {
    diagnostics: Object.freeze(warnings),
    nodes,
    ok: true,
  };
}

/** Parse semantic HTML into a Plate document result. */
export function parseHtml(
  source: string,
  options?: HtmlParseOptions
): HtmlDocumentParseResult {
  const parsed = parseHtmlNodesBounded(source, options);
  if (!parsed.ok) {
    return Object.freeze({
      diagnostics: parsed.diagnostics,
      ok: false as const,
    });
  }
  return Object.freeze({
    diagnostics: parsed.diagnostics,
    document: { children: parsed.nodes },
    ok: true as const,
  });
}

/** Serialize a Plate document or node list into semantic HTML. */
export function serializeHtml(
  source: DocumentValue | readonly Descendant[],
  options?: HtmlSerializeOptions & { readonly includeEditorAttrs?: boolean }
): HtmlSerializeResult {
  return Object.freeze({
    data: serializeNodesToHtml(source, {
      includeEditorAttrs: options?.includeEditorAttrs === true,
      projection: options?.projection,
    }),
    diagnostics: Object.freeze([]),
    ok: true,
  });
}

export const HtmlPlugin = definePlugin({
  api: ({ editor }): HtmlApi => ({
    deserialize: (html: string) => compileHtmlToNodes(html),
    parse: (
      source: string,
      options?: HtmlEditorParseOptions
    ): HtmlDocumentParseResult => parseHtml(source, options),
    parseSlice: (
      source: string,
      options?: HtmlEditorParseOptions
    ): HtmlSliceParseResult => {
      const parsed = parseHtmlNodesBounded(source, options);
      if (!parsed.ok) {
        return Object.freeze({
          diagnostics: parsed.diagnostics,
          ok: false as const,
        });
      }
      return Object.freeze({
        diagnostics: parsed.diagnostics,
        ok: true as const,
        slice: {
          content: parsed.nodes,
          openEnd: 0,
          openStart: 0,
        },
      });
    },
    serialize: (
      sourceOrOptions?:
        | DocumentValue
        | (HtmlEditorSerializeOptions & {
            readonly includeEditorAttrs?: boolean;
          })
        | readonly Descendant[]
    ): HtmlSerializeResult => {
      const isDirectSource =
        sourceOrOptions !== undefined &&
        (Array.isArray(sourceOrOptions) ||
          (typeof sourceOrOptions === 'object' &&
            'children' in sourceOrOptions));
      const opts = isDirectSource
        ? undefined
        : (sourceOrOptions as
            | (HtmlEditorSerializeOptions & {
                readonly includeEditorAttrs?: boolean;
              })
            | undefined);
      const target = isDirectSource
        ? (sourceOrOptions as DocumentValue | readonly Descendant[])
        : (opts?.document ?? editor.read.value());
      return serializeHtml(target, opts);
    },
  }),
  formats: {
    html: {
      deserialize: (input) =>
        typeof input === 'string' ? compileHtmlToNodes(input) : [],
      serialize: (node) =>
        serializeNodesToHtml(
          Array.isArray(node) ? (node as Descendant[]) : [node as Descendant]
        ),
    },
  },
  key: 'html',
});
