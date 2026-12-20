import {
  type Descendant,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  escapeHtmlText,
  extractSlice,
  getNodeAtDoc,
  HtmlCodecPort,
  isElementNode,
  isTextNode,
  isUnsafeCssValue,
  type Path,
  type Point,
  sanitizeStyleString,
  sanitizeTag,
  sanitizeUrl,
  type Selection,
  serializeAttrs,
  serializeStyle,
  type TextNode,
  type TextSelection,
  type Transaction,
} from '../../../core';
import { getTransferFormats } from '../../../core/editor-plugins';
import { reportTransferError } from '../../../core/transfer-formats';
import {
  hasClipboardIndent,
  renderClipboardElement,
} from '../../../dom/html-clipboard';
import {
  stripReviewMarks,
  nextSiblingPath,
  isCollapsedSelection,
  findFirstLeafPath,
  findLastLeafPoint,
  isInlineTypeName,
  isInsideNestedEditorRoot,
} from '../../../dom/input-helpers';
import type { InputClipboardContext } from '../../../dom/input/clipboard-types';
import { inputFeatures } from '../../../dom/input/features';
import type {
  InputHandlers,
  RichClipboardCtx,
} from '../../../dom/input/handler-types';
import { applyRichHtmlPasteInPlace } from './html-insert';

export function encodePluginTransferFormats(
  editor: Editor,
  clipboardData: Pick<DataTransfer, 'setData'>,
  slicePayload: {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  }
): void {
  const writtenMimes = new Set<string>();
  for (const { format: fmt, context } of getTransferFormats(editor)) {
    if (typeof fmt.encode !== 'function' || !fmt.mimeType) continue;
    if (writtenMimes.has(fmt.mimeType)) continue;
    try {
      const result = fmt.encode({
        ...context,
        slice: slicePayload,
      });
      if (typeof result === 'string' && result.length > 0) {
        clipboardData.setData(fmt.mimeType, result);
        writtenMimes.add(fmt.mimeType);
      }
    } catch (error) {
      reportTransferError(error);
    }
  }
}

function findLiveVoidDomText(
  ctx: RichClipboardCtx,
  voidNode: ElementNode
): string {
  const existing = voidNode.children
    .map((c) => (isTextNode(c) ? c.text : ''))
    .join('')
    .replaceAll('\uFEFF', '')
    .trim();
  if (existing) return existing;
  const readDomTextForNode = (liveNode: ElementNode): string => {
    const key = ctx.editor.read.key(liveNode, ctx.root);
    if (key === null) return '';
    const keyStr = String(key);
    const domEl = ctx.editable.querySelector<HTMLElement>(
      `[data-widget-key="${keyStr}"], [data-editor-node-key="${keyStr}"], [data-node-key="${keyStr}"]`
    );
    if (!domEl) return '';
    const t = (domEl.textContent ?? '').replaceAll('\uFEFF', '').trim();
    return t;
  };
  const matchesVoidShape = (cand: ElementNode): boolean => {
    if (cand.type !== voidNode.type) return false;
    for (const [k, v] of Object.entries(voidNode)) {
      if (k === 'children' || k === 'id' || k === 'type') continue;
      if (cand[k] !== v) return false;
    }
    return true;
  };
  const activeSel = ctx.getActiveSelection();
  if (activeSel) {
    const vp = ctx.findEnclosingVoidPath(activeSel.anchor.path);
    if (vp) {
      const cur = ctx.readNode(vp);
      if (cur && isElementNode(cur) && matchesVoidShape(cur)) {
        const t = readDomTextForNode(cur);
        if (t) return t;
      }
    }
  }
  const walk = (nodes: readonly Descendant[]): string => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      if (ctx.isVoidBlock(n) && matchesVoidShape(n)) {
        const t = readDomTextForNode(n);
        if (t) return t;
      }
      const nested = walk(n.children);
      if (nested) return nested;
    }
    return '';
  };
  return walk(ctx.editor.read.children(ctx.root));
}

export function enrichVoidNodesForClipboardDisplay(
  ctx: RichClipboardCtx,
  node: Descendant
): Descendant {
  if (isTextNode(node)) return node;
  if (ctx.isVoidBlock(node)) {
    const liveText = findLiveVoidDomText(ctx, node);
    if (liveText) {
      return { ...node, children: [{ text: liveText }] };
    }
    return node;
  }
  let changed = false;
  const nextChildren = node.children.map((ch) => {
    const enriched = enrichVoidNodesForClipboardDisplay(ctx, ch);
    if (enriched !== ch) changed = true;
    return enriched;
  });
  return changed ? { ...node, children: nextChildren } : node;
}

interface PluginHtmlFormatEncoder {
  readonly encode?: (ctx: Record<string, unknown>) => unknown;
  readonly serialize?: (node: unknown, ctx?: unknown) => unknown;
}

function collectPluginHtmlEncoders(
  editor: Editor
): ReadonlyMap<string, PluginHtmlFormatEncoder> {
  const encoders = new Map<string, PluginHtmlFormatEncoder>();
  const htmlCodecs = editor.kit.codecs.get('html');
  if (htmlCodecs) {
    for (const [key, codec] of htmlCodecs) {
      if (codec && typeof codec === 'object') {
        encoders.set(key, codec);
      }
    }
  }
  const defineFormats = <T>(spec: T): T => spec;
  for (const entry of editor.kit.pluginsOrdered) {
    const spec = entry.handle.spec as unknown as Record<string, unknown>;
    const rawFormats = spec.formats;
    let resolvedFormats: Record<string, unknown> | null = null;
    if (typeof rawFormats === 'function') {
      try {
        const res = (rawFormats as (ctx: Record<string, unknown>) => unknown)({
          defineFormats,
          plugins: editor.kit.pluginsOrdered,
          schema: editor.kit.schema,
        });
        if (res && typeof res === 'object') {
          resolvedFormats = res as Record<string, unknown>;
        }
      } catch {
        // Ignore failing format factories during clipboard serialization.
      }
    } else if (rawFormats && typeof rawFormats === 'object') {
      resolvedFormats = rawFormats as Record<string, unknown>;
    }
    const htmlFmt =
      (resolvedFormats?.html as PluginHtmlFormatEncoder | undefined) ??
      (spec.html as PluginHtmlFormatEncoder | undefined);
    if (
      htmlFmt &&
      typeof htmlFmt === 'object' &&
      (typeof htmlFmt.encode === 'function' ||
        typeof htmlFmt.serialize === 'function')
    ) {
      const schemaRec = spec.schema as
        | {
            readonly element?: { readonly type?: string };
            readonly mark?: { readonly key?: string };
          }
        | undefined;
      const nodeRec = spec.node as { readonly type?: string } | undefined;
      const keys = new Set<string>();
      if (typeof entry.handle.key === 'string') keys.add(entry.handle.key);
      if (typeof nodeRec?.type === 'string') keys.add(nodeRec.type);
      if (typeof schemaRec?.element?.type === 'string') {
        keys.add(schemaRec.element.type);
      }
      if (typeof schemaRec?.mark?.key === 'string') {
        keys.add(schemaRec.mark.key);
      }
      for (const k of keys) {
        if (!encoders.has(k)) encoders.set(k, htmlFmt);
      }
    }
  }
  return encoders;
}

function renderEncodedHtmlDescriptor(
  encoded: unknown,
  innerHtml: string
): string | null {
  if (typeof encoded === 'string') return encoded;
  if (!encoded || typeof encoded !== 'object') return null;
  const rec = encoded as {
    readonly attributes?: Readonly<Record<string, unknown>>;
    readonly attrs?: Readonly<Record<string, unknown>>;
    readonly className?: string;
    readonly html?: string;
    readonly style?: Readonly<Record<string, string | number>> | string;
    readonly tag?: string;
  };
  if (typeof rec.html === 'string') return rec.html;
  if (typeof rec.tag !== 'string' || !rec.tag) return null;
  const tag = sanitizeTag(rec.tag, 'span');
  const attrs: Record<string, string | undefined> = {};
  const rawAttrs = rec.attributes ?? rec.attrs;
  if (rawAttrs && typeof rawAttrs === 'object') {
    for (const [k, v] of Object.entries(rawAttrs)) {
      if (v === undefined || v === null || v === false) continue;
      attrs[k] =
        v === true
          ? ''
          : typeof v === 'string' ||
              typeof v === 'number' ||
              typeof v === 'bigint'
            ? String(v)
            : typeof v === 'symbol'
              ? v.toString()
              : JSON.stringify(v);
    }
  }
  if (typeof rec.className === 'string' && rec.className) {
    attrs.class = attrs.class
      ? `${attrs.class} ${rec.className}`
      : rec.className;
  }
  if (typeof rec.style === 'string' && rec.style) {
    const safeStyle = sanitizeStyleString(rec.style);
    if (safeStyle) {
      attrs.style = attrs.style ? `${attrs.style};${safeStyle}` : safeStyle;
    }
  } else if (rec.style && typeof rec.style === 'object') {
    const serialized = serializeStyle(rec.style);
    if (serialized) {
      attrs.style = attrs.style ? `${attrs.style};${serialized}` : serialized;
    }
  }
  const attrStr = serializeAttrs(attrs);
  if (tag === 'img' || tag === 'br' || tag === 'hr' || tag === 'col') {
    return `<${tag}${attrStr} />`;
  }
  return `<${tag}${attrStr}>${innerHtml}</${tag}>`;
}

function collectElementPlainText(node: Descendant): string {
  if (isTextNode(node)) return node.text.replaceAll('\uFEFF', '');
  return node.children.map(collectElementPlainText).join('');
}

function serializeRichLeafHtml(
  leaf: TextNode,
  encoders: ReadonlyMap<string, PluginHtmlFormatEncoder>
): string {
  let out = escapeHtmlText(leaf.text.replaceAll('\uFEFF', ''));
  for (const [k, v] of Object.entries(leaf)) {
    if (k === 'text' || v === undefined || v === null || v === false) continue;
    const enc = encoders.get(k);
    if (enc && typeof enc.encode === 'function') {
      try {
        const res = enc.encode({ leaf, mark: k, node: leaf, value: v });
        const wrapped = renderEncodedHtmlDescriptor(res, out);
        if (wrapped !== null) {
          out = wrapped;
          continue;
        }
      } catch {
        // Fall through.
      }
    }
    if (k === 'code' && v) out = `<code>${out}</code>`;
    else if (k === 'bold' && v) out = `<strong>${out}</strong>`;
    else if (k === 'italic' && v) out = `<em>${out}</em>`;
    else if (k === 'underline' && v) out = `<u>${out}</u>`;
    else if (k === 'strikethrough' && v) out = `<s>${out}</s>`;
    else if (k === 'subscript' && v) out = `<sub>${out}</sub>`;
    else if (k === 'superscript' && v) out = `<sup>${out}</sup>`;
    else if (
      k === 'fontSize' &&
      (typeof v === 'string' || typeof v === 'number')
    ) {
      const cssVal = typeof v === 'number' ? `${v}px` : v;
      if (!isUnsafeCssValue(cssVal)) {
        out = `<span style="font-size: ${escapeHtmlAttr(cssVal)}">${out}</span>`;
      }
    } else if (k === 'color' && typeof v === 'string' && !isUnsafeCssValue(v)) {
      out = `<span style="color: ${escapeHtmlAttr(v)}">${out}</span>`;
    } else if (
      k === 'backgroundColor' &&
      typeof v === 'string' &&
      !isUnsafeCssValue(v)
    ) {
      out = `<span style="background-color: ${escapeHtmlAttr(v)}">${out}</span>`;
    }
  }
  return out;
}

function isModernListBlock(node: Descendant): boolean {
  if (!isElementNode(node)) return false;
  return (
    typeof node.listType === 'string' || typeof node.listStyleType === 'string'
  );
}

function serializeRichElementHtml(
  editor: Editor,
  el: ElementNode,
  path: Path,
  encoders: ReadonlyMap<string, PluginHtmlFormatEncoder>
): string {
  const renderChildren = (children: readonly Descendant[], basePath: Path) =>
    serializeRichNodesList(editor, children, basePath, encoders);

  const enc = encoders.get(el.type);
  if (enc && typeof enc.encode === 'function') {
    try {
      const inner = renderChildren(el.children, path);
      const res = enc.encode({
        childrenHtml: inner,
        element: el,
        node: el,
        renderChildren: () => inner,
      });
      const rendered = renderEncodedHtmlDescriptor(res, inner);
      if (rendered !== null) return rendered;
    } catch {
      // Fall through.
    }
  }

  const tableHtml = inputFeatures(editor).table?.serializeTableClipboardHtml(
    el,
    path,
    renderChildren
  );
  if (tableHtml !== null && tableHtml !== undefined) return tableHtml;

  const { type } = el;
  if (type === 'link' || type === 'a') {
    const rawUrl = typeof el.url === 'string' ? el.url : '';
    const safeUrl = sanitizeUrl(rawUrl) ?? '';
    return `<a${serializeAttrs({
      href: safeUrl || undefined,
      rel: typeof el.rel === 'string' ? el.rel : undefined,
      target: typeof el.target === 'string' ? el.target : undefined,
      title: typeof el.title === 'string' ? el.title : undefined,
    })}>${renderChildren(el.children, path)}</a>`;
  }
  if (type === 'codeBlock' || type === 'code_block' || type === 'code-block') {
    const rawText = collectElementPlainText(el);
    let trailingNewlines = 0;
    for (let i = rawText.length - 1; i >= 0 && rawText[i] === '\n'; i -= 1) {
      trailingNewlines += 1;
    }
    const protectedAttrs: Record<string, string | undefined> = {
      'data-editor-html-code-trailing-newlines':
        trailingNewlines > 0 ? String(trailingNewlines) : undefined,
      'data-editor-html-language':
        typeof el.language === 'string' && el.language
          ? el.language
          : typeof el.lang === 'string' && el.lang
            ? el.lang
            : undefined,
    };
    return `<pre${serializeAttrs(undefined, undefined, undefined, protectedAttrs)}><code>${renderChildren(el.children, path)}</code></pre>`;
  }
  if (type === 'image' || type === 'img') {
    const safeUrl = sanitizeUrl(typeof el.url === 'string' ? el.url : '') ?? '';
    const figStyles: Record<string, string | number> = {};
    if (typeof el.width === 'number' && Number.isFinite(el.width)) {
      figStyles.width = `${el.width}px`;
    } else if (typeof el.width === 'string' && !isUnsafeCssValue(el.width)) {
      figStyles.width = el.width;
    }
    const captionText = collectElementPlainText(el);
    const captionHtml = captionText
      ? `<figcaption>${renderChildren(el.children, path)}</figcaption>`
      : '';
    return `<figure${serializeAttrs({ class: 'editor-image', style: serializeStyle(figStyles) || undefined })}><img${serializeAttrs({ alt: typeof el.alt === 'string' ? el.alt : '', height: typeof el.naturalHeight === 'number' ? String(el.naturalHeight) : undefined, src: safeUrl || undefined, width: typeof el.naturalWidth === 'number' ? String(el.naturalWidth) : undefined })} />${captionHtml}</figure>`;
  }
  if (type === 'mediaEmbed' || type === 'media_embed') {
    const safeUrl = sanitizeUrl(typeof el.url === 'string' ? el.url : '') ?? '';
    const figStyles: Record<string, string | number> = {};
    if (typeof el.width === 'number' && Number.isFinite(el.width)) {
      figStyles.width = `${el.width}px`;
    } else if (typeof el.width === 'string' && !isUnsafeCssValue(el.width)) {
      figStyles.width = el.width;
    }
    const figProtectedAttrs: Record<string, string | undefined> = {
      'data-editor-html-media-provider':
        typeof el.provider === 'string' && el.provider
          ? el.provider
          : undefined,
      'data-editor-html-media-source-url':
        typeof el.sourceUrl === 'string' && el.sourceUrl
          ? el.sourceUrl
          : undefined,
    };
    const captionText = collectElementPlainText(el);
    const captionHtml = captionText
      ? `<figcaption>${renderChildren(el.children, path)}</figcaption>`
      : '';
    return `<figure${serializeAttrs({ class: 'editor-media-embed', style: serializeStyle(figStyles) || undefined }, undefined, undefined, figProtectedAttrs)}><iframe${serializeAttrs({ src: safeUrl || undefined })}></iframe>${captionHtml}</figure>`;
  }
  if (type === 'paragraph' || type === 'p') {
    return `<p>${renderChildren(el.children, path)}</p>`;
  }
  if (type === 'heading' || /^h[1-6]$/.test(type)) {
    const level =
      type === 'heading' &&
      typeof el.level === 'number' &&
      el.level >= 1 &&
      el.level <= 6
        ? el.level
        : /^h[1-6]$/.test(type)
          ? Number(type[1])
          : 1;
    return `<h${level}>${renderChildren(el.children, path)}</h${level}>`;
  }
  if (type === 'blockquote' || type === 'block-quote') {
    return `<blockquote>${renderChildren(el.children, path)}</blockquote>`;
  }
  return renderClipboardElement(editor, el, path);
}

export function serializeRichNodesList(
  editor: Editor,
  nodes: readonly Descendant[],
  basePath: Path,
  encoders = collectPluginHtmlEncoders(editor)
): string {
  const parts: string[] = [];
  let i = 0;
  const codec = !basePath.length && editor.getPort(HtmlCodecPort);
  while (i < nodes.length) {
    const node = nodes[i];
    if (isTextNode(node)) {
      parts.push(serializeRichLeafHtml(node, encoders));
      i += 1;
      continue;
    }
    if (codec && hasClipboardIndent(node)) {
      const start = i;
      do {
        i += 1;
      } while (i < nodes.length && hasClipboardIndent(nodes[i]));
      parts.push(codec.serialize(nodes.slice(start, i)));
      continue;
    }
    if (isModernListBlock(node)) {
      const listType =
        typeof node.listType === 'string'
          ? node.listType
          : node.listStyleType === 'decimal'
            ? 'numbered'
            : 'bulleted';
      const listTag = listType === 'numbered' ? 'ol' : 'ul';
      const items: string[] = [];
      while (i < nodes.length && isModernListBlock(nodes[i])) {
        const item = nodes[i] as ElementNode;
        const itemListType =
          typeof item.listType === 'string'
            ? item.listType
            : item.listStyleType === 'decimal'
              ? 'numbered'
              : 'bulleted';
        const itemTag = itemListType === 'numbered' ? 'ol' : 'ul';
        if (itemTag !== listTag) break;
        const liProtectedAttrs: Record<string, string | undefined> = {
          'data-editor-html-checked':
            typeof item.checked === 'boolean'
              ? String(item.checked)
              : undefined,
          'data-editor-html-indent':
            typeof item.indent === 'number' ? String(item.indent) : undefined,
          'data-editor-html-list-id':
            typeof item.listId === 'string' ? item.listId : undefined,
          'data-editor-html-list-start':
            typeof item.listStart === 'number'
              ? String(item.listStart)
              : undefined,
          'data-editor-html-list-style':
            typeof item.listStyle === 'string' ? item.listStyle : undefined,
          'data-editor-html-list-type': itemListType,
        };
        const inner = serializeRichNodesList(
          editor,
          item.children,
          [...basePath, i],
          encoders
        );
        items.push(
          `<li${serializeAttrs(undefined, undefined, undefined, liProtectedAttrs)}>${inner}</li>`
        );
        i += 1;
      }
      parts.push(`<${listTag}>${items.join('')}</${listTag}>`);
      continue;
    }
    parts.push(
      serializeRichElementHtml(editor, node, [...basePath, i], encoders)
    );
    i += 1;
  }
  return parts.join('');
}

export function parseClipboardHtmlDoc(
  doc: Document,
  html: string
): Document | null {
  const docCtor =
    doc.defaultView?.Document ??
    (typeof Document === 'function' ? Document : undefined);
  if (typeof docCtor?.parseHTMLUnsafe === 'function') {
    return docCtor.parseHTMLUnsafe(html);
  }
  const inertDoc = doc.implementation?.createHTMLDocument?.('');
  if (!inertDoc) return null;
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  inertDoc.body.innerHTML = bodyMatch
    ? bodyMatch[1]
    : html.replace(/<meta\b[^>]*>/gi, '');
  return inertDoc;
}

export function serializeCopyPlainText(
  ctx: InputClipboardContext,
  nodes: readonly Descendant[],
  allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  activeRootName: string = ctx.root ?? 'main'
): string {
  const { editor, isSchemaInline, isTableGridNode, isTableRowNode } = ctx;
  type PlainTextEncodeCtx = {
    readonly document: {
      readonly children: readonly Descendant[];
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    };
    readonly editor: Editor;
    readonly node: ElementNode;
    readonly parent: ElementNode | null;
    readonly path: readonly number[];
    readonly root: string;
  };
  type PlainTextFormatsObj = {
    readonly plainText?: {
      readonly encode?: (ctx: PlainTextEncodeCtx) => string | null | undefined;
    };
  };
  const plainTextEncoders = new Map<
    string,
    (ctx: PlainTextEncodeCtx) => string | null | undefined
  >();
  const defineFormatsIdentity = <T>(formats: T): T => formats;
  for (const entry of editor.kit.pluginsOrdered) {
    const def = entry.handle.spec as {
      readonly formats?:
        | PlainTextFormatsObj
        | ((ctx: {
            readonly defineFormats: typeof defineFormatsIdentity;
            readonly editor: Editor;
            readonly name: string;
            readonly schema: { readonly type: string };
          }) => PlainTextFormatsObj | null | undefined);
      readonly node?: { readonly type?: string };
    };
    const nodeType = def.node?.type ?? entry.key;
    let resolvedFormats: PlainTextFormatsObj | null | undefined;
    if (typeof def.formats === 'function') {
      try {
        resolvedFormats = def.formats({
          defineFormats: defineFormatsIdentity,
          editor,
          name: entry.key,
          schema: { type: nodeType },
        });
      } catch {
        resolvedFormats = undefined;
      }
    } else {
      resolvedFormats = def.formats;
    }
    const encode = resolvedFormats?.plainText?.encode;
    if (
      typeof encode === 'function' &&
      nodeType &&
      !plainTextEncoders.has(nodeType)
    ) {
      plainTextEncoders.set(nodeType, encode);
    }
  }
  const copyDoc = {
    children: nodes,
    ...(allRoots ? { roots: allRoots } : {}),
  };
  const serializeNode = (
    n: Descendant,
    parent: ElementNode | null,
    path: readonly number[]
  ): string => {
    if (isTextNode(n)) return n.text;
    const encoder = plainTextEncoders.get(n.type);
    if (encoder) {
      try {
        const encoded = encoder({
          document: copyDoc,
          editor,
          node: n,
          parent,
          path,
          root: activeRootName,
        });
        if (typeof encoded === 'string') return encoded;
      } catch {
        // Fall through to default child serialization.
      }
    }
    const { childRoots } = n as { readonly childRoots?: unknown };
    if (
      childRoots &&
      typeof childRoots === 'object' &&
      !Array.isArray(childRoots) &&
      allRoots
    ) {
      const rootParts: string[] = [];
      for (const rootName of Object.values(
        childRoots as Record<string, unknown>
      )) {
        if (typeof rootName === 'string' && Object.hasOwn(allRoots, rootName)) {
          const rootNodes = allRoots[rootName];
          if (Array.isArray(rootNodes) && rootNodes.length > 0) {
            rootParts.push(
              serializeCopyPlainText(ctx, rootNodes, allRoots, rootName)
            );
          }
        }
      }
      if (rootParts.length > 0) return rootParts.join('\n');
    }
    if (isTableRowNode(n)) {
      return n.children
        .map((c, idx) => serializeNode(c, n, [...path, idx]))
        .join('\t');
    }
    if (isTableGridNode(n)) {
      const rowLines = n.children.map((c, idx) =>
        serializeNode(c, n, [...path, idx])
      );
      return rowLines.length > 0 ? `${rowLines.join('\n')}\n` : '';
    }
    const hasBlockChildren = n.children.some(
      (c) => isElementNode(c) && !isInlineTypeName(c.type, isSchemaInline)
    );
    return hasBlockChildren
      ? serializeNodeList(n.children, n, path)
      : n.children
          .map((c, idx) => serializeNode(c, n, [...path, idx]))
          .join('');
  };
  const getCopyListKind = (
    el: ElementNode
  ): 'bulleted' | 'numbered' | 'task' | null => {
    if (
      el.listType === 'bulleted' ||
      el.listType === 'numbered' ||
      el.listType === 'task'
    ) {
      return el.listType;
    }
    if (typeof el.listStyleType === 'string' && el.listStyleType.length > 0) {
      const t = el.listStyleType.toLowerCase();
      if (t === 'todo' || t === 'task') return 'task';
      if (
        t === 'disc' ||
        t === 'circle' ||
        t === 'square' ||
        t === 'bulleted'
      ) {
        return 'bulleted';
      }
      return 'numbered';
    }
    return null;
  };
  const serializeNodeList = (
    listNodes: readonly Descendant[],
    parent: ElementNode | null,
    parentPath: readonly number[]
  ): string => {
    const counters = new Map<
      number,
      { listId: string | null; ordinal: number }
    >();
    const clearDeeper = (maxDepth: number) => {
      for (const key of [...counters.keys()]) {
        if (key > maxDepth) counters.delete(key);
      }
    };
    const lines: string[] = [];
    for (let idx = 0; idx < listNodes.length; idx += 1) {
      const n = listNodes[idx];
      const body = serializeNode(n, parent, [...parentPath, idx]);
      if (!isElementNode(n)) {
        counters.clear();
        lines.push(body);
        continue;
      }
      const kind = getCopyListKind(n);
      if (!kind) {
        counters.clear();
        lines.push(body);
        continue;
      }
      const indent =
        typeof n.indent === 'number' && n.indent >= 1
          ? Math.floor(n.indent)
          : 1;
      const depth = Math.max(0, indent - 1);
      clearDeeper(depth);
      let marker: string;
      if (kind === 'task') {
        marker = `- [${n.checked === true ? 'x' : ' '}]`;
      } else if (kind === 'bulleted') {
        marker = '-';
      } else {
        const listId =
          typeof n.listId === 'string' && n.listId.length > 0 ? n.listId : null;
        const prev = counters.get(depth);
        const restart =
          typeof n.listRestart === 'number' &&
          Number.isSafeInteger(n.listRestart) &&
          n.listRestart >= 1
            ? n.listRestart
            : null;
        const start =
          typeof n.listStart === 'number' &&
          Number.isSafeInteger(n.listStart) &&
          n.listStart >= 1
            ? n.listStart
            : 1;
        const ordinal =
          restart !== null
            ? restart
            : prev && prev.listId === listId
              ? prev.ordinal + 1
              : start;
        counters.set(depth, { listId, ordinal });
        marker = `${ordinal}.`;
      }
      lines.push(`${'  '.repeat(depth)}${marker} ${body}`);
    }
    return lines.join('\n');
  };
  return serializeNodeList(nodes, null, []);
}

export function extractCoverageFilteredCopySlice(
  ctx: InputClipboardContext,
  rootChildren: readonly Descendant[],
  from: Point,
  to: Point,
  collectReferencedRoots: (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => Record<string, readonly Descendant[]> | undefined
) {
  const { editor, slotView } = ctx;
  const isExcludedCoverageBlock = (blockIdx: number): boolean => {
    const blockEl = slotView.getBlockElement(blockIdx);
    if (!blockEl) return false;
    if (
      blockEl.getAttribute('data-editor-dom-coverage-copy-policy') ===
        'exclude' ||
      blockEl.querySelector(
        '[data-editor-dom-coverage-edge="owner"][data-editor-dom-coverage-copy-policy="exclude"]'
      ) !== null
    ) {
      return true;
    }
    const ownerEl =
      blockEl.getAttribute('data-editor-dom-coverage-edge') === 'owner'
        ? blockEl
        : blockEl.querySelector<HTMLElement>(
            '[data-editor-dom-coverage-edge="owner"]'
          );
    if (!ownerEl) return false;
    return (
      ownerEl.getAttribute('data-editor-dom-coverage-copy-policy') !== 'model'
    );
  };
  const startTopIdx = from.path[0] ?? 0;
  const endTopIdx = to.path[0] ?? startTopIdx;
  let hasExcluded = false;
  for (let i = startTopIdx; i <= endTopIdx; i += 1) {
    if (isExcludedCoverageBlock(i)) {
      hasExcluded = true;
      break;
    }
  }
  if (!hasExcluded) return undefined;
  const kept: Descendant[] = [];
  for (let i = startTopIdx; i <= endTopIdx; i += 1) {
    if (isExcludedCoverageBlock(i)) continue;
    const block = rootChildren[i];
    if (!block) continue;
    if (i === startTopIdx) {
      const part = extractSlice(
        rootChildren,
        from,
        findLastLeafPoint(block, [i]),
        editor.kit.schema
      );
      kept.push(...part.fragment.map(stripReviewMarks));
    } else if (i === endTopIdx) {
      const startPt: Point = isElementNode(block)
        ? { offset: 0, path: findFirstLeafPath(block.children, [i]) }
        : { offset: 0, path: [i] };
      const part = extractSlice(rootChildren, startPt, to, editor.kit.schema);
      kept.push(...part.fragment.map(stripReviewMarks));
    } else {
      kept.push(stripReviewMarks(block));
    }
  }
  if (kept.length === 0) return null;
  const roots = collectReferencedRoots(kept, editor.read.value().roots);
  return {
    content: kept,
    openEnd: 0,
    openStart: 0,
    ...(roots ? { roots } : {}),
  };
}

export function isPlainHtmlPayload(
  doc: Document,
  html: string,
  text: string,
  supportsRichHtml: boolean
): boolean {
  if (!text) return false;
  if (html.length > 5 * 1024 * 1024) return true;
  if (!supportsRichHtml || !/<[a-z!/]/i.test(html)) return true;
  try {
    const parsed = parseClipboardHtmlDoc(doc, html);
    if (parsed?.body) {
      const bodyText = parsed.body.textContent ?? '';
      if (parsed.body.children.length === 0 && bodyText === text) {
        return true;
      }
      if (
        bodyText.trim().length === 0 &&
        !parsed.body.querySelector('img, hr, table, iframe, video, audio, svg')
      ) {
        return true;
      }
    }
  } catch {
    // Fall through to rich HTML path.
  }
  return false;
}

function applyParsedHtmlSlice(
  ctx: InputClipboardContext,
  html: string,
  targetSelection?: Selection | null
): boolean {
  const {
    ORIGIN_PASTE,
    doc,
    editor,
    getDefaultParagraphType,
    isSchemaInline,
    root,
    runCmdMw,
    syncSelectionToDOM,
  } = ctx;
  const parseSliceFn = (
    editor as unknown as {
      readonly api?: {
        readonly html?: {
          readonly parseSlice?: (source: string) => {
            readonly ok?: boolean;
            readonly slice?: {
              readonly content?: readonly Descendant[];
              readonly openEnd?: number;
              readonly openStart?: number;
            };
          };
        };
      };
    }
  ).api?.html?.parseSlice;
  const containsBlobImageNode = (nodes: readonly Descendant[]): boolean => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      if (
        (n.type === 'img' || n.type === 'image') &&
        typeof n.url === 'string' &&
        /^blob:/i.test(n.url.trim())
      ) {
        return true;
      }
      if (n.children.length > 0 && containsBlobImageNode(n.children)) {
        return true;
      }
    }
    return false;
  };
  const parseBlobHtmlNodes = (sourceHtml: string): Descendant[] | null => {
    try {
      const parsedDoc = parseClipboardHtmlDoc(doc, sourceHtml);
      const body = parsedDoc?.body;
      if (!body) return null;
      const imageNodeType =
        editor.kit.schema.nodes.has('image') ||
        editor.kit.pluginsByKey.has('image')
          ? 'image'
          : 'img';
      const buildImgElement = (
        imgEl: Element,
        captionEl?: Element | null
      ): ElementNode | null => {
        const src = (imgEl.getAttribute('src') ?? '').trim();
        if (!src) return null;
        if (
          !/^blob:/i.test(src) &&
          !/^data:image\//i.test(src) &&
          !/^https?:\/\//i.test(src)
        ) {
          return null;
        }
        const alt = imgEl.getAttribute('alt') ?? '';
        const widthNum = Number(imgEl.getAttribute('width'));
        const heightNum = Number(imgEl.getAttribute('height'));
        const captionText = captionEl?.textContent ?? '';
        return {
          ...(alt ? { alt } : {}),
          children: [{ text: captionText }],
          ...(Number.isFinite(heightNum) && heightNum > 0
            ? { naturalHeight: heightNum }
            : {}),
          ...(Number.isFinite(widthNum) && widthNum > 0
            ? { naturalWidth: widthNum }
            : {}),
          type: imageNodeType,
          url: src,
        };
      };
      const out: Descendant[] = [];
      const walk = (container: Node) => {
        for (const child of Array.from(container.childNodes)) {
          if (child.nodeType === 3) {
            const txt = child.textContent ?? '';
            if (txt.trim().length > 0) {
              out.push({
                children: [{ text: txt }],
                type: getDefaultParagraphType(),
              });
            }
            continue;
          }
          if (child.nodeType !== 1) continue;
          const el = child as Element;
          const tag = el.tagName.toLowerCase();
          if (tag === 'figure') {
            const imgEl = el.querySelector('img');
            if (imgEl) {
              const built = buildImgElement(
                imgEl,
                el.querySelector('figcaption')
              );
              if (built) {
                out.push(built);
                continue;
              }
            }
          }
          if (tag === 'img') {
            const built = buildImgElement(el);
            if (built) {
              out.push(built);
              continue;
            }
          }
          if (el.querySelector('img[src^="blob:"]')) {
            walk(el);
            continue;
          }
          if (typeof parseSliceFn === 'function') {
            const sub = parseSliceFn(el.outerHTML);
            if (
              sub?.ok &&
              Array.isArray(sub.slice?.content) &&
              sub.slice.content.length > 0
            ) {
              out.push(...sub.slice.content);
              continue;
            }
          }
          const fallbackText = el.textContent ?? '';
          if (fallbackText.length > 0) {
            out.push({
              children: [{ text: fallbackText }],
              type: getDefaultParagraphType(),
            });
          }
        }
      };
      walk(body);
      return out.length > 0 ? out : null;
    } catch {
      return null;
    }
  };
  const hasBlobImgSrc = /src\s*=\s*["']?blob:/i.test(html);
  try {
    const parsed =
      typeof parseSliceFn === 'function' ? parseSliceFn(html) : undefined;
    let rawSlice =
      parsed?.ok &&
      parsed.slice &&
      Array.isArray(parsed.slice.content) &&
      parsed.slice.content.length > 0
        ? parsed.slice
        : null;
    if (
      hasBlobImgSrc &&
      (!rawSlice || !containsBlobImageNode(rawSlice.content ?? []))
    ) {
      const blobNodes = parseBlobHtmlNodes(html);
      if (blobNodes && blobNodes.length > 0) {
        rawSlice = { content: blobNodes, openEnd: 0, openStart: 0 };
      }
    }
    const sliceContent = rawSlice?.content;
    if (rawSlice && Array.isArray(sliceContent) && sliceContent.length > 0) {
      const firstNode = sliceContent.length === 1 ? sliceContent[0] : null;
      const isSinglePlainPara = Boolean(
        firstNode &&
        isElementNode(firstNode) &&
        firstNode.type === 'paragraph' &&
        !firstNode.listStyleType &&
        !firstNode.align &&
        firstNode.indent === undefined &&
        firstNode.children.length > 0 &&
        firstNode.children.every(
          (c) =>
            isTextNode(c) ||
            (isElementNode(c) && isInlineTypeName(c.type, isSchemaInline))
        )
      );
      const finalSlice =
        isSinglePlainPara && !rawSlice.openStart && !rawSlice.openEnd
          ? { ...rawSlice, openEnd: 1, openStart: 1 }
          : rawSlice;
      editor.tx(
        () => {
          runCmdMw('replaceSlice', { slice: finalSlice }, (resolved) => {
            const rec = resolved as { readonly slice?: any } & Record<
              string,
              unknown
            >;
            const nextSlice = rec && 'slice' in rec ? rec.slice : finalSlice;
            return editor.tx(
              (tx) => {
                if (targetSelection) {
                  tx.setSelection(targetSelection);
                }
                tx.slice.replace(
                  nextSlice,
                  root !== undefined ? { root } : undefined
                );
              },
              { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
            );
          });
        },
        { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
      );
      syncSelectionToDOM();
      return true;
    }
  } catch {
    // Fall through to clipboard-rich parser.
  }
  return false;
}

export const createPasteTaggedEditor: InputHandlers['createPasteTaggedEditor'] =
  (editor, origin) =>
    Object.create(editor, {
      tx: {
        value: (
          fn: (tx: Transaction) => void,
          opts?: Parameters<Editor['tx']>[1]
        ) => {
          const prevTags = opts?.tags;
          const nextTags =
            typeof prevTags === 'string'
              ? prevTags === 'paste'
                ? [prevTags]
                : [prevTags, 'paste']
              : prevTags
                ? prevTags.includes('paste')
                  ? prevTags
                  : [...prevTags, 'paste']
                : ['paste'];
          return editor.tx(fn, {
            ...opts,
            origin:
              opts?.origin && opts.origin !== 'dom:paste-html'
                ? opts.origin
                : origin,
            tags: nextTags,
          });
        },
      },
    }) as Editor;

export const handleRichHtmlPaste: InputHandlers['handleRichHtmlPaste'] = (
  ctx,
  html,
  text,
  commitPlainTextPaste,
  captured
) => {
  const hasPlateDescriptorHtml =
    /src\s*=\s*["']?blob:/i.test(html) ||
    html.includes('data-editor-html-') ||
    html.includes('data-schema-') ||
    html.includes('class="editor-image"') ||
    html.includes('class="editor-media-embed"');
  if (!captured && hasPlateDescriptorHtml && applyParsedHtmlSlice(ctx, html)) {
    return;
  }
  const boundSession = captured?.boundSession ?? ctx.editor.getSession();
  const boundEpoch =
    captured?.boundEpoch ?? (boundSession as { readonly epoch: number }).epoch;
  const boundDocVersion =
    captured?.boundDocVersion ?? ctx.editor.read.docVersion();
  const boundSelection =
    captured !== undefined ? captured.boundSelection : ctx.getActiveSelection();
  const fallbackPoint = captured?.fallbackPoint ??
    ctx.getActiveTextPoint() ?? { offset: 0, path: [0, 0] };
  const pasteEditor = createPasteTaggedEditor(ctx.editor, ctx.ORIGIN_PASTE);
  {
    if (
      ctx.isDestroyed() ||
      ctx.isReadOnly() ||
      !ctx.isSessionBound(boundSession, boundEpoch) ||
      ctx.editor.read.docVersion() !== boundDocVersion
    ) {
      return;
    }
    if (applyParsedHtmlSlice(ctx, html, boundSelection)) {
      return;
    }
    const res = applyRichHtmlPasteInPlace({
      boundDocVersion,
      boundEpoch,
      boundSelection,
      boundSession,
      deleteRange: (tx, sel, r) =>
        ctx.deleteSelectedRange(
          tx,
          sel,
          r,
          ctx.isTableCellNode,
          ctx.isTableGridNode,
          ctx.isSchemaInline,
          ctx.isVoidType,
          'replace'
        ),
      editor: pasteEditor,
      fallbackPoint,
      html,
      isCancelled: () => ctx.isDestroyed() || ctx.isReadOnly(),
      root: ctx.root,
    });
    if (
      !res.applied &&
      !res.cancelled &&
      !res.vetoed &&
      text &&
      !ctx.isDestroyed() &&
      !ctx.isReadOnly() &&
      ctx.isSessionBound(boundSession, boundEpoch) &&
      ctx.editor.read.docVersion() === boundDocVersion
    ) {
      commitPlainTextPaste(text, boundSelection, fallbackPoint);
    }
  }
};

export const commitMultilinePlainTextPasteRich: InputHandlers['commitMultilinePlainTextPasteRich'] =
  (ctx, lines, activeSel, isRange, basePt) => {
    const {
      ORIGIN_PASTE,
      commitCollapsedSelection,
      deleteSelectionInTx,
      editor,
      insertTextWithStoredMarks,
      isSchemaInline,
      root,
      runTx,
    } = ctx;
    const storedMarks = editor.read.marks();
    runTx(
      (tx) => {
        let curPt = isRange
          ? deleteSelectionInTx(tx, activeSel as TextSelection, 'replace')
          : (basePt as Point);
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          if (i > 0) {
            const parentPath = curPt.path.slice(0, -1);
            const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
            const splitInline =
              parentNode &&
              isElementNode(parentNode) &&
              isInlineTypeName(parentNode.type, isSchemaInline) &&
              parentPath.length >= 2;
            const blockPath = splitInline
              ? parentPath.slice(0, -1)
              : parentPath;
            if (splitInline) {
              tx.splitNode(
                blockPath,
                (parentPath.at(-1) ?? 0) + 1,
                undefined,
                root
              );
            } else {
              tx.splitNode(curPt.path, curPt.offset, undefined, root);
            }
            const nextBlockPath = nextSiblingPath(blockPath);
            const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, root);
            if (
              nextBlock &&
              isElementNode(nextBlock) &&
              nextBlock.children.length === 0
            ) {
              tx.insertNodes(nextBlockPath, 0, [{ text: '' }], root);
            }
            curPt = { offset: 0, path: [...nextBlockPath, 0] };
          }
          if (line.length > 0) {
            if (storedMarks !== null) {
              curPt = insertTextWithStoredMarks(tx, curPt, line, storedMarks);
            } else {
              tx.insertText(curPt.path, curPt.offset, line, root);
              curPt = { offset: curPt.offset + line.length, path: curPt.path };
            }
          }
        }
        commitCollapsedSelection(tx, curPt);
        if (storedMarks !== null) {
          const finalLeaf = getNodeAtDoc(tx.getValue(), curPt.path, root);
          if (
            !finalLeaf ||
            !isTextNode(finalLeaf) ||
            finalLeaf.text.length === 0
          ) {
            tx.setStoredMarks(storedMarks);
          }
        }
      },
      ORIGIN_PASTE,
      false
    );
  };

export const normalizeBuiltInPasteSliceRich: InputHandlers['normalizeBuiltInPasteSliceRich'] =
  (ctx, builtInSlice, targetPtForPaste, text, commitPlainTextPaste) => {
    const {
      hasCmdMw,
      isSchemaInline,
      isTableCellNode,
      isTextOnlyCellNode,
      isVoidBlock,
      readNode,
      resolveBlockPathForPoint,
    } = ctx;
    const isInlineOrText = (n: Descendant): boolean =>
      isTextNode(n) ||
      (isElementNode(n) && isInlineTypeName(n.type, isSchemaInline));
    const targetBlock = targetPtForPaste
      ? readNode(resolveBlockPathForPoint(targetPtForPaste))
      : null;
    if (
      !hasCmdMw('replaceSlice') &&
      targetBlock &&
      isElementNode(targetBlock) &&
      isTableCellNode(targetBlock) &&
      isTextOnlyCellNode(targetBlock)
    ) {
      const canLandInline =
        builtInSlice.content.every(isInlineOrText) ||
        (builtInSlice.content.length === 1 &&
          builtInSlice.openStart > 0 &&
          builtInSlice.openEnd > 0 &&
          isElementNode(builtInSlice.content[0]) &&
          !isVoidBlock(builtInSlice.content[0]) &&
          !isInlineTypeName(builtInSlice.content[0].type, isSchemaInline) &&
          builtInSlice.content[0].children.every(isInlineOrText));
      if (!canLandInline) {
        if (text) commitPlainTextPaste(text);
        return { handled: true, slice: builtInSlice };
      }
    }
    const firstBuiltIn =
      builtInSlice.content.length === 1 ? builtInSlice.content[0] : null;
    const isSinglePlainParaSlice = Boolean(
      firstBuiltIn &&
      isElementNode(firstBuiltIn) &&
      (firstBuiltIn.type === 'paragraph' || firstBuiltIn.type === 'p') &&
      !firstBuiltIn.listType &&
      !firstBuiltIn.listStyleType &&
      !firstBuiltIn.align &&
      firstBuiltIn.indent === undefined &&
      firstBuiltIn.children.length > 0 &&
      firstBuiltIn.children.every(isInlineOrText)
    );
    const isTargetNonEmptyPara = Boolean(
      targetBlock &&
      isElementNode(targetBlock) &&
      (targetBlock.type === 'paragraph' || targetBlock.type === 'p') &&
      !targetBlock.listType &&
      !targetBlock.listStyleType &&
      !(
        targetBlock.children.length === 1 &&
        isTextNode(targetBlock.children[0]) &&
        targetBlock.children[0].text.length === 0
      )
    );
    return {
      handled: false,
      slice:
        isSinglePlainParaSlice &&
        isTargetNonEmptyPara &&
        !builtInSlice.openStart &&
        !builtInSlice.openEnd
          ? { ...builtInSlice, openEnd: 1, openStart: 1 }
          : builtInSlice,
    };
  };

export const collectReferencedRootsRich: InputHandlers['collectReferencedRootsRich'] =
  (nodes, allRoots) => {
    if (!allRoots) return undefined;
    const collected: Record<string, readonly Descendant[]> = {};
    const visit = (list: readonly Descendant[]): void => {
      for (const n of list) {
        if (!isElementNode(n)) continue;
        const { childRoots } = n as { readonly childRoots?: unknown };
        if (
          childRoots &&
          typeof childRoots === 'object' &&
          !Array.isArray(childRoots)
        ) {
          for (const rKey of Object.values(
            childRoots as Record<string, unknown>
          )) {
            if (
              typeof rKey === 'string' &&
              Object.hasOwn(allRoots, rKey) &&
              !Object.hasOwn(collected, rKey)
            ) {
              collected[rKey] = allRoots[rKey];
              visit(allRoots[rKey]);
            }
          }
        }
        if (n.children.length > 0) visit(n.children);
      }
    };
    visit(nodes);
    return Object.keys(collected).length > 0 ? collected : undefined;
  };

export const isForeignWidgetClipboardTargetRich: InputHandlers['isForeignWidgetClipboardTargetRich'] =
  (ctx, target, surfaceEntry) => {
    const FORM_TAGS_LOCAL = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
    if (
      surfaceEntry.kind === 'foreign-widget' &&
      !isInsideNestedEditorRoot(ctx.editable, target) &&
      ctx.getEditableActiveElement() === ctx.editable
    ) {
      let isBlockedEl = false;
      let cur: Node | null = target instanceof Node ? target : null;
      while (cur && cur !== ctx.editable) {
        if (cur.nodeType === 1) {
          const el = cur as HTMLElement;
          if (
            FORM_TAGS_LOCAL.has(el.tagName) ||
            el.getAttribute('data-editor') === 'true'
          ) {
            isBlockedEl = true;
            break;
          }
        }
        cur = cur.parentNode;
      }
      if (!isBlockedEl) {
        const rawSel = ctx.editor.read.selection();
        if (
          rawSel !== null &&
          (rawSel.kind === 'node' ||
            rawSel.kind === 'grid' ||
            (rawSel.kind === 'text' && !isCollapsedSelection(rawSel)))
        ) {
          return false;
        }
      }
    }
    return true;
  };

export const extractCollapsedVoidCopySliceRich: InputHandlers['extractCollapsedVoidCopySliceRich'] =
  (ctx, sel, targetRoot) => {
    const readNodeInRoot = (p: Path) => ctx.editor.read.node(p, targetRoot);
    let voidPath: Path | null = null;
    for (let len = 1; len <= sel.anchor.path.length; len += 1) {
      const prefix = sel.anchor.path.slice(0, len);
      const n = readNodeInRoot(prefix);
      if (n && isElementNode(n) && ctx.isVoidBlock(n)) {
        voidPath = prefix;
        break;
      }
    }
    if (!voidPath) return null;
    const voidNode = readNodeInRoot(voidPath);
    if (!voidNode) return null;
    let wrapped: Descendant = voidNode;
    const depth = voidPath.length > 1 ? voidPath.length - 1 : 0;
    for (let d = depth; d >= 1; d -= 1) {
      const ancestor = readNodeInRoot(voidPath.slice(0, d));
      if (ancestor && isElementNode(ancestor)) {
        wrapped = { ...ancestor, children: [wrapped] };
      }
    }
    const content = [stripReviewMarks(wrapped)];
    const roots = collectReferencedRootsRich(
      content,
      ctx.editor.read.value().roots
    );
    return {
      content,
      openEnd: depth,
      openStart: depth,
      ...(roots ? { roots } : {}),
    };
  };

export const deferTrustedPasteToBeforeInputRich: InputHandlers['deferTrustedPasteToBeforeInputRich'] =
  (ctx, event, html, text, runDefaultPaste) => {
    const dt = event.clipboardData;
    const dataMap = new Map<string, string>();
    const types = Array.from(dt?.types ?? []);
    if (dt) {
      for (const type of types) {
        try {
          dataMap.set(type, dt.getData(type));
        } catch {
          // Ignore
        }
      }
      for (const common of [
        'text/html',
        'text/plain',
        'text/rtf',
        'application/x-editor-fragment',
        // oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
        'application/x-plate-slice',
        // oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
        'application/x-plate-fragment',
        'application/x-slate-fragment',
      ]) {
        if (!dataMap.has(common)) {
          try {
            const val = dt.getData(common);
            if (val) dataMap.set(common, val);
          } catch {
            // Ignore
          }
        }
      }
    }
    const snapshotDt = dt
      ? ({
          files: (dt.files ? Array.from(dt.files) : []) as unknown as FileList,
          getData: (format: string) => dataMap.get(format) ?? '',
          types,
        } as unknown as DataTransfer)
      : null;
    const pasteBoundSession = ctx.editor.getSession();
    const pasteBoundEpoch = pasteBoundSession.epoch;
    const syntheticEv = {
      clipboardData: snapshotDt,
      preventDefault: () => {},
    } as unknown as ClipboardEvent;
    const commitStashedPaste = () => {
      if (!ctx.isSessionBound(pasteBoundSession, pasteBoundEpoch)) return;
      if (snapshotDt && ctx.pluginRuntime && ctx.hasCmdMw('insertData')) {
        const pasteEditor = createPasteTaggedEditor(
          ctx.editor,
          ctx.ORIGIN_PASTE
        );
        ctx.pluginRuntime.runWithCommandMiddleware(
          'insertData',
          snapshotDt,
          () => runDefaultPaste(syntheticEv, html, text, true),
          pasteEditor
        );
        return;
      }
      runDefaultPaste(syntheticEv, html, text, true);
    };
    ctx.clearPendingNativePaste();
    const timer = setTimeout(() => {
      if (
        ctx.getPendingNativePaste() === commitStashedPaste &&
        !ctx.isDestroyed() &&
        !ctx.isReadOnly() &&
        ctx.isSessionBound(pasteBoundSession, pasteBoundEpoch)
      ) {
        ctx.clearPendingNativePaste();
        commitStashedPaste();
      }
    }, 0);
    ctx.setPendingNativePaste(commitStashedPaste, timer);
  };
