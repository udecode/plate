import {
  cloneValue,
  compileHtmlToNodes,
  definePlugin,
  type Descendant,
  type DocumentValue,
  getNodeAt,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  renderNodeToHtml,
} from '../core';
import type {
  HtmlApi,
  HtmlDocumentParseResult,
  HtmlEditorParseOptions,
  HtmlEditorSerializeOptions,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
} from './types';

export { compileHtmlToNodes };

function resolveProjectionNodes(
  nodes: readonly Descendant[],
  projection: 'accepted' | 'proposed'
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const rec = node as Record<string, unknown>;
    let hasInsert = false;
    let hasDelete = false;
    const updatePrevs: Array<Record<string, unknown>> = [];

    if (Array.isArray(rec.authored)) {
      for (const entry of rec.authored) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          continue;
        }
        const item = entry as Record<string, unknown>;
        if (item.kind === 'insert') hasInsert = true;
        else if (item.kind === 'delete') hasDelete = true;
        else if (
          item.kind === 'update' &&
          item.prev &&
          typeof item.prev === 'object' &&
          !Array.isArray(item.prev)
        ) {
          updatePrevs.push(item.prev as Record<string, unknown>);
        }
      }
    }

    let hasBareSuggestion = rec.suggestion === true;
    for (const key of Object.keys(rec)) {
      if (!key.startsWith('suggestion_')) continue;
      const val = rec[key];
      if (val === true) {
        hasBareSuggestion = true;
      } else if (val && typeof val === 'object' && !Array.isArray(val)) {
        const entry = val as Record<string, unknown>;
        if (entry.type === 'insert') hasInsert = true;
        else if (entry.type === 'delete') hasDelete = true;
      }
    }
    if (hasBareSuggestion && !hasDelete) hasInsert = true;
    if (isElementNode(node) && node.type === 'suggestion') hasInsert = true;

    if (
      (projection === 'accepted' && hasInsert) ||
      (projection === 'proposed' && hasDelete)
    ) {
      continue;
    }

    const cleaned: Record<string, unknown> = {};
    for (const key of Object.keys(rec)) {
      if (
        !isSafeObjectKey(key) ||
        key === 'children' ||
        key === 'authored' ||
        key === 'suggestion' ||
        key.startsWith('suggestion_')
      ) {
        continue;
      }
      cleaned[key] = cloneValue(rec[key]);
    }
    if (projection === 'accepted' && updatePrevs.length > 0) {
      for (let i = updatePrevs.length - 1; i >= 0; i -= 1) {
        const prev = updatePrevs[i];
        for (const k of Object.keys(prev)) {
          if (!isSafeObjectKey(k) || k === 'children' || k === 'text') continue;
          if (prev[k] === undefined) delete cleaned[k];
          else cleaned[k] = cloneValue(prev[k]);
        }
      }
    }
    if (isElementNode(node)) {
      const nextChildren = resolveProjectionNodes(node.children, projection);
      cleaned.children =
        nextChildren.length === 0 && node.children.length > 0
          ? [{ text: '' }]
          : nextChildren;
    }
    out.push(cleaned as unknown as Descendant);
  }
  return out;
}

function applyProposedSuggestionRecords(
  children: Descendant[],
  records:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined
): void {
  const col =
    records && Object.hasOwn(records, 'suggestions')
      ? records.suggestions
      : undefined;
  if (!col) return;
  const sugs: Array<{
    readonly createdAt: number;
    readonly kind: 'delete' | 'insert';
    readonly offset: number;
    readonly path: readonly number[];
    readonly text: string;
  }> = [];
  for (const key of Object.keys(col)) {
    if (!isSafeObjectKey(key)) continue;
    const item = col[key];
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (
      r.id === key &&
      (r.kind === 'insert' || r.kind === 'delete') &&
      typeof r.offset === 'number' &&
      Number.isFinite(r.offset) &&
      Array.isArray(r.path) &&
      typeof r.text === 'string' &&
      r.root === undefined
    ) {
      sugs.push({
        createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
        kind: r.kind,
        offset: r.offset,
        path: r.path as readonly number[],
        text: r.text,
      });
    }
  }
  if (sugs.length === 0) return;
  sugs.sort((a, b) => b.offset - a.offset || b.createdAt - a.createdAt);
  for (const sug of sugs) {
    const leaf = getNodeAt(children, sug.path);
    if (!leaf || !isTextNode(leaf)) continue;
    const mut = leaf as { text: string };
    const off = Math.max(0, Math.min(Math.floor(sug.offset), mut.text.length));
    if (sug.kind === 'insert') {
      mut.text = mut.text.slice(0, off) + sug.text + mut.text.slice(off);
    } else {
      mut.text = mut.text.slice(0, off) + mut.text.slice(off + sug.text.length);
    }
  }
}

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
      ? { children: cloneValue(source) }
      : cloneValue(source as DocumentValue);
    const clonedChildren = cloneValue(doc.children) as Descendant[];
    if (options.projection === 'proposed') {
      applyProposedSuggestionRecords(clonedChildren, doc.records);
    }
    nodes = resolveProjectionNodes(clonedChildren, options.projection);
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

/** Parse semantic HTML into a Plate document result. */
export function parseHtml(
  source: string,
  _options?: HtmlParseOptions
): HtmlDocumentParseResult {
  return Object.freeze({
    diagnostics: Object.freeze([]),
    document: { children: compileHtmlToNodes(source) },
    ok: true,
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
      _options?: HtmlEditorParseOptions
    ): HtmlSliceParseResult =>
      Object.freeze({
        diagnostics: Object.freeze([]),
        ok: true,
        slice: {
          content: compileHtmlToNodes(source),
          openEnd: 0,
          openStart: 0,
        },
      }),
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
