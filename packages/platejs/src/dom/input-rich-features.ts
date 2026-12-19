import {
  AuthoredPolicyPort,
  type CompiledSchema,
  type Descendant,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  escapeHtmlText,
  extractSlice,
  getNodeAtDoc,
  HistoryReplayPort,
  isElementNode,
  isProtectedEditorAttr,
  isTextNode,
  isUnsafeCssValue,
  type Path,
  pathEquals,
  type Point,
  renderNodeToHtml,
  resolveSanitizedAttrs,
  sanitizeHtmlFragment,
  sanitizeStyleString,
  sanitizeTag,
  sanitizeUrl,
  type Selection,
  SelectionApi,
  serializeAttrs,
  serializeStyle,
  type TextNode,
  type TextSelection,
  type Transaction,
  VOID_TAGS,
} from '../core';
import { EDITOR_INTERNALS, getRawSession } from '../core/commit-pipeline';
import { getEditorViewAuthored } from '../core/editor-view';
import type { MountedViewEntry } from './drag-registry';
import {
  type ActiveDragSession,
  beginDragSession,
  endActiveDragSession,
  isCopyModifierActive,
} from './drag-session';
import type { InputClipboardContext } from './input-clipboard';
import type { InputKeydownAdvancedContext } from './input-keydown-advanced';
import type { InputPointerDragContext } from './input-pointer-drag';
import type {
  DomRichFeaturesModule,
  PendingBottomPaddingClick,
  RichAutoScrollState,
  RichClipboardCtx,
  RichDragDropCtx,
  RichSetRootArrowCtx,
} from './input-rich-registry';
import { getDomTableModule } from './input-table-registry';
import {
  collectDirectChildElements,
  collectOwnLeafTextNodes,
  getContentContainer,
  toDOMPoint,
} from './reconciler';
import {
  clearDOMSelection,
  getCaretViewportRect,
  modifyDOMSelection,
  readDOMSelectionRange,
  writeDOMSelectionPoints,
} from './selection-writes';
import type { EditorDomElement } from './types';

function buildTransferRegistry(editor: Editor) {
  return {
    type: (pluginRef: unknown): string | undefined => {
      if (!pluginRef) return undefined;
      if (typeof pluginRef === 'string') return pluginRef;
      try {
        const inst = editor.plugin(pluginRef as any);
        if (inst?.schema?.type) return inst.schema.type;
      } catch {
        // Fallback to spec inspection below.
      }
      const rec = pluginRef as Record<string, unknown>;
      const spec = (rec.spec ?? rec) as Record<string, unknown>;
      const node = spec.node as { readonly type?: string } | undefined;
      const schemaEl = (
        spec.schema as
          | { readonly element?: { readonly type?: string } }
          | undefined
      )?.element;
      return (
        node?.type ??
        schemaEl?.type ??
        (typeof rec.key === 'string' ? rec.key : undefined)
      );
    },
  };
}

function readPluginStateForEntry(
  editor: Editor,
  entry: { readonly handle: { readonly spec: unknown } }
): unknown {
  try {
    const inst = editor.plugin(entry.handle as any);
    if (inst?.store && typeof inst.store.get === 'function') {
      return inst.store.get();
    }
  } catch {
    // Fallback to initialState below.
  }
  return (entry.handle.spec as { readonly initialState?: unknown })
    .initialState;
}

interface CollectedTransferFormat {
  readonly entry: { readonly handle: { readonly spec: unknown } };
  readonly fmt: {
    readonly accept?: (ctx: Record<string, unknown>) => boolean;
    readonly decode?: (ctx: Record<string, unknown>) => unknown;
    readonly encode?: (ctx: Record<string, unknown>) => unknown;
    readonly mimeType?: string;
    readonly priority?: number;
  };
  readonly order: number;
}

function collectPluginTransferFormatEntries(
  editor: Editor
): CollectedTransferFormat[] {
  const out: CollectedTransferFormat[] = [];
  let order = 0;
  const addList = (
    entry: { readonly handle: { readonly spec: unknown } },
    raw: unknown
  ) => {
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
      if (item && typeof item === 'object') {
        const currentOrder = order;
        order += 1;
        out.push({
          entry,
          fmt: item as CollectedTransferFormat['fmt'],
          order: currentOrder,
        });
      }
    }
  };
  for (const entry of editor.kit.pluginsOrdered) {
    const spec = entry.handle.spec as unknown as Record<string, unknown>;
    const entryOpts = (
      entry as unknown as { readonly options?: Record<string, unknown> }
    ).options;
    const specOpts =
      spec.options && typeof spec.options === 'object'
        ? (spec.options as Record<string, unknown>)
        : undefined;
    addList(entry, spec.dataTransferFormats);
    addList(entry, spec.formats);
    if (
      entryOpts?.dataTransferFormats !== undefined &&
      entryOpts.dataTransferFormats !== spec.dataTransferFormats
    ) {
      addList(entry, entryOpts.dataTransferFormats);
    }
    if (
      specOpts?.dataTransferFormats !== undefined &&
      specOpts.dataTransferFormats !== spec.dataTransferFormats &&
      specOpts.dataTransferFormats !== entryOpts?.dataTransferFormats
    ) {
      addList(entry, specOpts.dataTransferFormats);
    }
    if (Array.isArray(spec.dependencies)) {
      for (const dep of spec.dependencies) {
        if (dep && typeof dep === 'object' && 'formats' in dep) {
          addList(entry, (dep as { readonly formats?: unknown }).formats);
        }
      }
    }
  }
  out.sort((a, b) => {
    const pa = typeof a.fmt.priority === 'number' ? a.fmt.priority : 0;
    const pb = typeof b.fmt.priority === 'number' ? b.fmt.priority : 0;
    if (pb !== pa) return pb - pa;
    return a.order - b.order;
  });
  return out;
}

function reportTransferError(err: unknown): void {
  if (typeof globalThis.reportError === 'function') {
    globalThis.reportError(err);
  } else {
    console.error(err);
  }
}

function tryDecodePluginTransferFormats(
  ctx: RichClipboardCtx,
  clipboardData: DataTransfer
): boolean {
  const specs = collectPluginTransferFormatEntries(ctx.editor).filter(
    (item) => typeof item.fmt.decode === 'function'
  );
  if (specs.length === 0) return false;
  const registry = buildTransferRegistry(ctx.editor);
  for (const { entry, fmt } of specs) {
    const mime = fmt.mimeType;
    if (!mime) continue;
    let data = '';
    try {
      data = clipboardData.getData(mime);
    } catch {
      continue;
    }
    if (!data) continue;
    const pluginState = readPluginStateForEntry(ctx.editor, entry);
    const diagnostics: unknown[] = [];
    const formatCtx = {
      data,
      editor: ctx.editor,
      pluginState,
      registry,
      report: (diagnostic: unknown) => {
        diagnostics.push(diagnostic);
      },
      snapshot: clipboardData,
    };
    if (typeof fmt.accept === 'function') {
      try {
        if (!fmt.accept(formatCtx)) continue;
      } catch (error) {
        reportTransferError(error);
        continue;
      }
    }
    let decoded: unknown = null;
    try {
      decoded = fmt.decode?.(formatCtx);
    } catch (error) {
      reportTransferError(error);
      continue;
    }
    if (decoded && typeof decoded === 'object') {
      const normalizedSlice =
        typeof (decoded as { readonly toJSON?: () => unknown }).toJSON ===
        'function'
          ? (decoded as { readonly toJSON: () => unknown }).toJSON()
          : decoded;
      const sliceContent = (
        normalizedSlice as { readonly content?: readonly unknown[] }
      )?.content;
      const hasContent = Array.isArray(sliceContent) && sliceContent.length > 0;
      if (!hasContent) {
        ctx.getOnPasteResult()?.({ diagnostics, inserted: false });
        return true;
      }
      ctx.editor.tx(
        () => {
          ctx.runCmdMw(
            'replaceSlice',
            { slice: normalizedSlice },
            (resolved) => {
              const rec = resolved as { readonly slice?: any } & Record<
                string,
                unknown
              >;
              const nextSlice =
                rec && 'slice' in rec ? rec.slice : normalizedSlice;
              return ctx.editor.tx(
                (tx) => {
                  tx.slice.replace(
                    nextSlice,
                    ctx.root !== undefined ? { root: ctx.root } : undefined
                  );
                },
                { merge: false, origin: ctx.ORIGIN_PASTE, tags: ['paste'] }
              );
            }
          );
        },
        { merge: false, origin: ctx.ORIGIN_PASTE, tags: ['paste'] }
      );
      ctx.syncSelectionToDOM();
      ctx.getOnPasteResult()?.({ diagnostics, inserted: true });
      return true;
    }
  }
  return false;
}

function encodePluginTransferFormats(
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
  const registry = buildTransferRegistry(editor);
  for (const { entry, fmt } of collectPluginTransferFormatEntries(editor)) {
    if (typeof fmt.encode !== 'function' || !fmt.mimeType) continue;
    if (writtenMimes.has(fmt.mimeType)) continue;
    try {
      const pluginState = readPluginStateForEntry(editor, entry);
      const result = fmt.encode({
        editor,
        pluginState,
        registry,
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

function getUploadSubmitFn(editor: Editor) {
  if (!editor.kit.pluginsByKey.has('upload')) return null;
  type UploadSubmitFn = (
    files: FileList | readonly File[],
    opts?: Record<string, unknown>
  ) => boolean;
  const edAny = editor as unknown as {
    readonly api?: { readonly upload?: { readonly submit?: UploadSubmitFn } };
    readonly plugin?: (key: string) => {
      readonly api?: { readonly submit?: UploadSubmitFn };
      readonly commands?: { readonly submit?: UploadSubmitFn };
      readonly update?: { readonly submit?: UploadSubmitFn };
    };
  };
  const uploadPlugin = edAny.plugin?.('upload');
  const fn =
    uploadPlugin?.update?.submit ??
    uploadPlugin?.commands?.submit ??
    uploadPlugin?.api?.submit ??
    edAny.api?.upload?.submit;
  return typeof fn === 'function' ? fn : null;
}

function handleDroppedFilesUpload(
  ctx: RichDragDropCtx,
  rawEvent: Event,
  event: DragEvent,
  coords: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target?: EventTarget | null;
  },
  droppedFiles: FileList
): boolean {
  const submitFn = ctx.getUploadSubmitFn();
  if (!submitFn) return false;
  // native-override: editor upload plugin consumes dropped files instead of browser navigating to dropped file
  event.preventDefault();
  const targetNode =
    coords.target instanceof Node
      ? coords.target
      : rawEvent.target instanceof Node
        ? rawEvent.target
        : null;
  let blockEl = targetNode
    ? ctx.findEnclosingBlockEl(
        ctx.editable,
        targetNode,
        ctx.getSelectionHintIdx()
      )
    : null;
  if (!blockEl) {
    const fromPoint = ctx.doc.elementFromPoint?.(
      coords.clientX,
      coords.clientY
    );
    if (fromPoint && ctx.inEditable(fromPoint)) {
      blockEl = ctx.findEnclosingBlockEl(
        ctx.editable,
        fromPoint,
        ctx.getSelectionHintIdx()
      );
    }
  }
  let submitOpts: Record<string, unknown> = {};
  if (blockEl && typeof blockEl.__edBlockIdx === 'number') {
    const targetBlock = ctx.getBlock(blockEl.__edBlockIdx);
    const blockKey = targetBlock
      ? ctx.editor.read.key(targetBlock, ctx.root)
      : null;
    if (blockKey !== null) {
      const rect = blockEl.getBoundingClientRect();
      const isAfter = coords.clientY > rect.top + rect.height / 2;
      submitOpts = isAfter ? { after: blockKey } : { before: blockKey };
    }
  }
  submitFn(droppedFiles, submitOpts);
  return true;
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

function enrichVoidNodesForClipboardDisplay(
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

  const tableHtml = getDomTableModule()?.serializeTableClipboardHtml(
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
  return renderNodeToHtml(el, path, {
    includeEditorAttrs: false,
    kit: editor.kit,
    sanitizeCustomHtml: sanitizeHtmlFragment,
    schema: editor.kit.schema,
  }).replaceAll('\uFEFF', '');
}

function serializeRichNodesList(
  editor: Editor,
  nodes: readonly Descendant[],
  basePath: Path,
  encoders: ReadonlyMap<string, PluginHtmlFormatEncoder>
): string {
  const parts: string[] = [];
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i];
    if (isTextNode(node)) {
      parts.push(serializeRichLeafHtml(node, encoders));
      i += 1;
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

function serializeRichClipboardSliceHtml(
  editor: Editor,
  nodes: readonly Descendant[],
  options?: { readonly inlineOnly?: boolean }
): string {
  const encoders = collectPluginHtmlEncoders(editor);
  if (
    options?.inlineOnly &&
    nodes.length === 1 &&
    isElementNode(nodes[0]) &&
    (nodes[0].type === 'paragraph' || nodes[0].type === 'p') &&
    !isModernListBlock(nodes[0])
  ) {
    return serializeRichNodesList(editor, nodes[0].children, [0], encoders);
  }
  return serializeRichNodesList(editor, nodes, [], encoders);
}

const resolveCodeBlockLineClickPoint: DomRichFeaturesModule['resolveCodeBlockLineClickPoint'] =
  ({ blockIdx, blockNode, doc, getBlock, isCodeBlockType, slotView, x, y }) => {
    if (!isCodeBlockType(blockNode.type)) return null;
    let leafPath: Path | null = null;
    let leafText = '';
    const findMultilineLeaf = (node: Descendant, path: Path): boolean => {
      if (isTextNode(node)) {
        if (node.text.includes('\n')) {
          leafPath = path;
          leafText = node.text;
          return true;
        }
        return false;
      }
      for (let i = 0; i < node.children.length; i += 1) {
        if (findMultilineLeaf(node.children[i], [...path, i])) return true;
      }
      return false;
    };
    if (!findMultilineLeaf(blockNode, [blockIdx]) || !leafPath) return null;
    const blockEl = slotView.getBlockElement(blockIdx);
    const textHost =
      blockEl?.querySelector<HTMLElement>(
        '[data-editor-text-flow-host="true"], [data-editor-node="text"]'
      ) ?? null;
    const domNodes: globalThis.Text[] = [];
    const domStarts: number[] = [];
    let totalDomLen = 0;
    let combinedDomText = '';
    if (textHost) {
      const walker = doc.createTreeWalker(textHost, 4);
      for (
        let cur = walker.nextNode() as globalThis.Text | null;
        cur;
        cur = walker.nextNode() as globalThis.Text | null
      ) {
        if (cur.data.length === 0) continue;
        domNodes.push(cur);
        domStarts.push(totalDomLen);
        totalDomLen += cur.data.length;
        combinedDomText += cur.data;
      }
    }
    if (domNodes.length === 0) {
      const startDom = toDOMPoint(
        slotView,
        { offset: 0, path: leafPath },
        null,
        getBlock
      );
      if (!startDom || startDom[0].nodeType !== 3) return null;
      const single = startDom[0] as globalThis.Text;
      domNodes.push(single);
      domStarts.push(0);
      totalDomLen = single.data.length;
      combinedDomText = single.data;
    }
    const domPointAt = (
      offset: number,
      preferEnd = false
    ): [globalThis.Text, number] => {
      const clamped = Math.max(0, Math.min(offset, totalDomLen));
      let lo = 0;
      let hi = domNodes.length - 1;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        const startAtMid = domStarts[mid];
        if (preferEnd ? startAtMid < clamped : startAtMid <= clamped) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      const targetNode = domNodes[lo];
      const localOff = Math.max(
        0,
        Math.min(clamped - domStarts[lo], targetNode.data.length)
      );
      return [targetNode, localOff];
    };
    const lines: Array<{ readonly end: number; readonly start: number }> = [];
    let lineStart = 0;
    for (let i = 0; i <= leafText.length; i += 1) {
      if (i === leafText.length || leafText[i] === '\n') {
        lines.push({ end: i, start: lineStart });
        lineStart = i + 1;
      }
    }
    const measured: Array<{
      readonly bottom: number;
      readonly end: number;
      readonly isBlank: boolean;
      readonly right: number;
      readonly start: number;
      readonly top: number;
    } | null> = [];
    let lastMeasuredBottom = Number.NEGATIVE_INFINITY;
    for (const line of lines) {
      try {
        const r = doc.createRange();
        const s = Math.min(line.start, totalDomLen);
        const e = Math.min(line.end, totalDomLen);
        if (s < e) {
          const [startNode, startOff] = domPointAt(s, false);
          const [endNode, endOff] = domPointAt(e, true);
          r.setStart(startNode, startOff);
          r.setEnd(endNode, endOff);
          const rects = Array.from(r.getClientRects()).filter(
            (rc) => rc.height > 0 || rc.width > 0
          );
          const rowRects = rects.filter(
            (rc) => y >= rc.top - 2 && y <= rc.bottom + 2
          );
          if (rowRects.length > 0) {
            let minTop = Number.POSITIVE_INFINITY;
            let maxBottom = Number.NEGATIVE_INFINITY;
            let maxRight = Number.NEGATIVE_INFINITY;
            for (const rc of rowRects) {
              if (rc.top < minTop) minTop = rc.top;
              if (rc.bottom > maxBottom) maxBottom = rc.bottom;
              if (rc.right > maxRight) maxRight = rc.right;
            }
            measured.push({
              bottom: maxBottom,
              end: line.end,
              isBlank: false,
              right: maxRight,
              start: line.start,
              top: minTop,
            });
            lastMeasuredBottom = maxBottom;
            continue;
          }
          const fallbackRect = rects.at(-1);
          if (fallbackRect) {
            measured.push({
              bottom: fallbackRect.bottom,
              end: line.end,
              isBlank: false,
              right: fallbackRect.right,
              start: line.start,
              top: fallbackRect.top,
            });
            lastMeasuredBottom = fallbackRect.bottom;
            continue;
          }
        } else {
          let blankRect: DOMRect | null = null;
          if (s < totalDomLen && combinedDomText[s] === '\n') {
            const [startNode, startOff] = domPointAt(s, false);
            const [endNode, endOff] = domPointAt(s + 1, true);
            r.setStart(startNode, startOff);
            r.setEnd(endNode, endOff);
            const br = r.getClientRects()[0] ?? r.getBoundingClientRect();
            if (
              br &&
              br.height > 0 &&
              (lastMeasuredBottom === Number.NEGATIVE_INFINITY ||
                br.top >= lastMeasuredBottom - 2)
            ) {
              blankRect = br;
            }
          }
          if (!blankRect) {
            const [startNode, startOff] = domPointAt(s, false);
            r.setStart(startNode, startOff);
            r.collapse(true);
            const cr = r.getClientRects()[0] ?? r.getBoundingClientRect();
            if (
              cr &&
              cr.height > 0 &&
              (lastMeasuredBottom === Number.NEGATIVE_INFINITY ||
                cr.top >= lastMeasuredBottom - 2)
            ) {
              blankRect = cr;
            }
          }
          if (blankRect) {
            measured.push({
              bottom: blankRect.bottom,
              end: line.end,
              isBlank: true,
              right: blankRect.right,
              start: line.start,
              top: blankRect.top,
            });
            lastMeasuredBottom = blankRect.bottom;
            continue;
          }
        }
      } catch {
        // Ignore range measurement errors.
      }
      measured.push(null);
    }
    for (let i = 0; i < lines.length; i += 1) {
      const m = measured[i];
      if (m) {
        if (y >= m.top - 2 && y <= m.bottom + 2) {
          if (m.isBlank) return { offset: m.start, path: leafPath };
          if (x >= m.right + 1) return { offset: m.end, path: leafPath };
          return null;
        }
      } else if (lines[i].start === lines[i].end) {
        let prevIdx = i - 1;
        while (prevIdx >= 0 && !measured[prevIdx]) prevIdx -= 1;
        let nextIdx = i + 1;
        while (nextIdx < measured.length && !measured[nextIdx]) nextIdx += 1;
        const prevM = prevIdx >= 0 ? measured[prevIdx] : null;
        const nextM = nextIdx < measured.length ? measured[nextIdx] : null;
        const gapCount = nextIdx - prevIdx - 1;
        if (prevM && nextM && gapCount > 0) {
          const totalGap = nextM.top - prevM.bottom;
          if (totalGap > 0) {
            const slotH = totalGap / gapCount;
            const slotIdx = i - prevIdx - 1;
            const bandTop = prevM.bottom + slotIdx * slotH;
            const bandBottom = bandTop + slotH;
            if (y >= bandTop - 1 && y <= bandBottom + 1) {
              return { offset: lines[i].start, path: leafPath };
            }
          }
        }
      }
    }
    return null;
  };

function normalizeInlineBlockChildren(
  ctx: RichDragDropCtx,
  tx: Transaction,
  blockPath: Path
): void {
  const block = getNodeAtDoc(tx.getValue(), blockPath, ctx.root);
  if (!block || !isElementNode(block)) return;
  for (let i = block.children.length - 1; i > 0; i -= 1) {
    const curBlock = getNodeAtDoc(tx.getValue(), blockPath, ctx.root);
    if (!curBlock || !isElementNode(curBlock)) return;
    const prev = curBlock.children[i - 1];
    const cur = curBlock.children[i];
    if (
      prev &&
      cur &&
      isTextNode(prev) &&
      isTextNode(cur) &&
      ctx.sameTextMarks(prev, cur)
    ) {
      if (cur.text.length > 0) {
        tx.insertText(
          [...blockPath, i - 1],
          prev.text.length,
          cur.text,
          ctx.root
        );
      }
      tx.removeNodes(blockPath, i, 1, ctx.root);
    }
  }
  let curBlock = getNodeAtDoc(tx.getValue(), blockPath, ctx.root);
  if (!curBlock || !isElementNode(curBlock)) return;
  for (let i = curBlock.children.length - 1; i >= 0; i -= 1) {
    curBlock = getNodeAtDoc(tx.getValue(), blockPath, ctx.root);
    if (!curBlock || !isElementNode(curBlock)) return;
    const child = curBlock.children[i];
    if (
      !child ||
      !isElementNode(child) ||
      !ctx.isInlineTypeName(child.type, ctx.isSchemaInline)
    ) {
      continue;
    }
    const next = curBlock.children[i + 1];
    if (!next || !isTextNode(next)) {
      tx.insertNodes(blockPath, i + 1, [{ text: '' }], ctx.root);
    }
    const prev = curBlock.children[i - 1];
    if (!prev || !isTextNode(prev)) {
      tx.insertNodes(blockPath, i, [{ text: '' }], ctx.root);
    }
  }
}

function handleVoidDragStart(
  ctx: RichDragDropCtx,
  event: DragEvent,
  rawTarget: Node,
  voidEl: HTMLElement,
  setDragState: (
    voidBlockDrag: {
      readonly boundEpoch: number;
      readonly boundSession: object;
      readonly fromIdx: number;
    } | null
  ) => void
): boolean {
  const voidPath = ctx.resolveVoidElementPath(voidEl);
  const voidNode = voidPath ? ctx.readNode(voidPath) : null;
  const isInlineVoidDrag = Boolean(
    voidPath &&
    voidPath.length >= 2 &&
    voidNode &&
    isElementNode(voidNode) &&
    ctx.isInlineTypeName(voidNode.type, ctx.isSchemaInline)
  );
  if (!isInlineVoidDrag && ctx.isForeignClipboardTarget(rawTarget)) {
    return true;
  }
  if (!voidPath || !voidNode || !isElementNode(voidNode)) return false;
  const content = [ctx.stripReviewMarks(voidNode)];
  const roots = ctx.collectReferencedRoots(
    content,
    ctx.editor.read.value().roots
  );
  const slicePayload = {
    content,
    openEnd: 0,
    openStart: 0,
    ...(roots ? { roots } : {}),
  };
  ctx.writeSliceToClipboardData(event.dataTransfer, slicePayload);
  const isInlineVoid =
    voidPath.length >= 2 &&
    ctx.isInlineTypeName(voidNode.type, ctx.isSchemaInline);
  const labelPlain =
    (typeof voidNode.label === 'string' && voidNode.label) ||
    (typeof voidNode.value === 'string' && voidNode.value) ||
    (voidEl.textContent ?? '').replaceAll('\uFEFF', '').trim();
  if (isInlineVoid && labelPlain && event.dataTransfer) {
    try {
      event.dataTransfer.setData('text/plain', labelPlain);
    } catch {
      // Ignore DataTransfer restrictions.
    }
  }
  try {
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copyMove';
  } catch {
    // Ignore environments disallowing effectAllowed writes.
  }
  if (
    voidPath.length === 1 &&
    !ctx.isInlineTypeName(voidNode.type, ctx.isSchemaInline)
  ) {
    const curSession = ctx.editor.getSession();
    setDragState({
      boundEpoch: curSession.epoch,
      boundSession: curSession,
      fromIdx: voidPath[0],
    });
  } else {
    setDragState(null);
    if (isInlineVoid) {
      const voidKey = ctx.editor.read.key(voidNode, ctx.root);
      const voidTextPt: Point = {
        offset: 0,
        path: ctx.findFirstLeafPath(voidNode.children, voidPath),
      };
      ctx.editor.tx(
        (tx) => {
          ctx.commitCollapsedSelection(tx, voidTextPt);
        },
        { merge: false, origin: 'dom:selection', save: false }
      );
      const dtHtml = event.dataTransfer?.getData('text/html') ?? '';
      const dtFrag =
        event.dataTransfer?.getData('application/x-editor-fragment') ?? null;
      beginDragSession({
        dataTransfer: event.dataTransfer,
        document: ctx.doc,
        draggedElements: [voidEl],
        fragment: dtFrag,
        html: dtHtml,
        kind: 'inline-void',
        nodeKeys: voidKey !== null ? [voidKey] : [],
        plainText:
          event.dataTransfer?.getData('text/plain') || labelPlain || '',
        slicePayload,
        sourceEditable: ctx.editable,
        sourceEditor: ctx.editor,
        sourceRoot: ctx.root,
      });
    }
  }
  return true;
}

function handleVoidBlockDrop(
  ctx: RichDragDropCtx,
  rawEvent: Event,
  event: DragEvent,
  voidDrag: {
    readonly boundEpoch: number;
    readonly boundSession: object;
    readonly fromIdx: number;
  },
  coords: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target?: EventTarget | null;
  }
): void {
  if (
    ctx.isReadOnly() ||
    ctx.isForeignClipboardTarget(rawEvent.target) ||
    !ctx.isSessionBound(voidDrag.boundSession, voidDrag.boundEpoch)
  ) {
    return;
  }
  const targetNode =
    coords.target instanceof Node
      ? coords.target
      : rawEvent.target instanceof Node
        ? rawEvent.target
        : null;
  const blockEl = targetNode
    ? ctx.findEnclosingBlockEl(
        ctx.editable,
        targetNode,
        ctx.getSelectionHintIdx()
      )
    : null;
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return;
  const targetIdx = blockEl.__edBlockIdx;
  const total = ctx.editor.read.blockCount(ctx.root);
  if (
    voidDrag.fromIdx < 0 ||
    voidDrag.fromIdx >= total ||
    targetIdx < 0 ||
    targetIdx >= total
  ) {
    return;
  }
  const voidTarget = ctx.findEnclosingVoidEl(targetNode);
  const rect = (voidTarget ?? blockEl).getBoundingClientRect();
  const after = coords.clientY > rect.top + rect.height / 2;
  let toIdx = after ? targetIdx + 1 : targetIdx;
  if (voidDrag.fromIdx < toIdx) toIdx -= 1;
  toIdx = Math.max(0, Math.min(toIdx, total - 1));
  // native-override: reorder dragged void block via model moveNode transaction instead of native DOM drop
  event.preventDefault();
  ctx.editor.tx(
    (tx) => {
      if (toIdx !== voidDrag.fromIdx) {
        tx.moveNode([voidDrag.fromIdx], [toIdx], ctx.root, ctx.root);
      }
      tx.setSelection({
        anchorPath: [toIdx],
        focusPath: [toIdx],
        kind: 'node',
        mode: 'block',
        paths: [[toIdx]],
        ...(ctx.root !== undefined ? { root: ctx.root } : {}),
      });
    },
    { merge: false, origin: 'dom:drag-drop' }
  );
  ctx.syncSelectionToDOM();
}

function handleInlineVoidDrop(
  ctx: RichDragDropCtx,
  rawEvent: Event,
  event: DragEvent,
  activeSession: ActiveDragSession,
  coords: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target?: EventTarget | null;
  }
): void {
  if (ctx.isReadOnly()) {
    endActiveDragSession(ctx.doc);
    return;
  }
  const hitEl =
    (coords.target instanceof Node
      ? ctx.findEnclosingVoidEl(coords.target)
      : null) ??
    ctx.findEnclosingVoidEl(rawEvent.target) ??
    ctx.findEnclosingVoidEl(
      ctx.doc.elementFromPoint?.(coords.clientX, coords.clientY) ?? null
    );
  const hitVoidPath = hitEl ? ctx.resolveVoidElementPath(hitEl) : null;
  const hitVoidNode = hitVoidPath ? ctx.readNode(hitVoidPath) : null;
  const isInlineVoidHit = Boolean(
    hitEl &&
    hitVoidPath &&
    hitVoidPath.length >= 2 &&
    hitVoidNode &&
    isElementNode(hitVoidNode) &&
    ctx.isInlineTypeName(hitVoidNode.type, ctx.isSchemaInline)
  );
  if (!isInlineVoidHit && ctx.isForeignClipboardTarget(rawEvent.target)) {
    endActiveDragSession(ctx.doc);
    return;
  }
  const isCopy =
    getRawSession(activeSession.sourceEditor) !== getRawSession(ctx.editor) ||
    isCopyModifierActive(ctx.doc, event);
  const fromKey = activeSession.nodeKeys[0];
  const fromPath =
    fromKey !== undefined
      ? ctx.findPathByNodeKeyInRoot(
          activeSession.sourceEditor,
          fromKey,
          activeSession.sourceRoot
        )
      : null;
  const fromNode = fromPath
    ? activeSession.sourceEditor.read.node(fromPath, activeSession.sourceRoot)
    : (activeSession.slicePayload?.content[0] ?? null);
  if (!fromNode || !isElementNode(fromNode)) {
    endActiveDragSession(ctx.doc);
    return;
  }
  const draggedClone = ctx.stripReviewMarks(fromNode);

  // native-override: move or copy dragged inline-void node via model transaction instead of native DOM drop
  event.preventDefault();
  endActiveDragSession(ctx.doc);

  if (isInlineVoidHit && hitEl && hitVoidPath) {
    const hitRect = hitEl.getBoundingClientRect();
    const isBefore = coords.clientX < hitRect.left + hitRect.width / 2;
    const targetBlockPath = hitVoidPath.slice(0, -1);
    const hitIdx = hitVoidPath.at(-1) ?? 0;
    const rawInsertIdx = isBefore ? hitIdx : hitIdx + 1;
    const sameEditorSameBlock =
      !isCopy &&
      activeSession.sourceEditor === ctx.editor &&
      activeSession.sourceRoot === ctx.root &&
      fromPath !== null &&
      pathEquals(fromPath.slice(0, -1), targetBlockPath);
    if (sameEditorSameBlock && fromPath) {
      const fromIdx = fromPath.at(-1) ?? 0;
      if (rawInsertIdx === fromIdx || rawInsertIdx === fromIdx + 1) return;
      ctx.editor.tx(
        (tx) => {
          if (rawInsertIdx > fromIdx) {
            tx.insertNodes(
              targetBlockPath,
              rawInsertIdx,
              [draggedClone],
              ctx.root
            );
            tx.removeNodes(targetBlockPath, fromIdx, 1, ctx.root);
          } else {
            tx.removeNodes(targetBlockPath, fromIdx, 1, ctx.root);
            tx.insertNodes(
              targetBlockPath,
              rawInsertIdx,
              [draggedClone],
              ctx.root
            );
          }
          normalizeInlineBlockChildren(ctx, tx, targetBlockPath);
        },
        { merge: false, origin: 'dom:drag-drop' }
      );
      ctx.editable.focus({ preventScroll: true });
      ctx.syncSelectionToDOM();
      return;
    }
    ctx.editor.tx(
      (tx) => {
        tx.insertNodes(targetBlockPath, rawInsertIdx, [draggedClone], ctx.root);
        normalizeInlineBlockChildren(ctx, tx, targetBlockPath);
        if (
          !isCopy &&
          activeSession.sourceEditor === ctx.editor &&
          fromPath &&
          fromPath.length >= 2
        ) {
          const srcBlockPath = fromPath.slice(0, -1);
          tx.removeNodes(
            srcBlockPath,
            fromPath.at(-1) ?? 0,
            1,
            activeSession.sourceRoot
          );
          if (activeSession.sourceRoot === ctx.root) {
            normalizeInlineBlockChildren(ctx, tx, srcBlockPath);
          }
        }
      },
      { merge: false, origin: 'dom:drag-drop' }
    );
    ctx.editable.focus({ preventScroll: true });
    ctx.syncSelectionToDOM();
    return;
  }

  const dropPt = ctx.resolveCaretPointFromCoords(
    coords.clientX,
    coords.clientY
  );
  if (!dropPt) return;
  const targetBlockPath = dropPt.path.slice(0, -1);
  const targetLeafIdx = dropPt.path.at(-1) ?? 0;
  const sameEditor =
    !isCopy &&
    activeSession.sourceEditor === ctx.editor &&
    activeSession.sourceRoot === ctx.root &&
    fromPath !== null;
  const sameBlock =
    sameEditor &&
    fromPath !== null &&
    pathEquals(fromPath.slice(0, -1), targetBlockPath);

  ctx.editor.tx(
    (tx) => {
      const insertAtLeaf = (leafIdx: number, offset: number) => {
        const leafPath = [...targetBlockPath, leafIdx];
        const leafNode = getNodeAtDoc(tx.getValue(), leafPath, ctx.root);
        if (leafNode && isTextNode(leafNode)) {
          const safeOff = Math.max(0, Math.min(offset, leafNode.text.length));
          if (safeOff === 0) {
            tx.insertNodes(targetBlockPath, leafIdx, [draggedClone], ctx.root);
          } else if (safeOff >= leafNode.text.length) {
            tx.insertNodes(
              targetBlockPath,
              leafIdx + 1,
              [draggedClone],
              ctx.root
            );
          } else {
            tx.splitLeaf(leafPath, safeOff, ctx.root);
            tx.insertNodes(
              targetBlockPath,
              leafIdx + 1,
              [draggedClone],
              ctx.root
            );
          }
        } else {
          tx.insertNodes(targetBlockPath, leafIdx, [draggedClone], ctx.root);
        }
      };

      if (sameBlock && fromPath) {
        const fromIdx = fromPath.at(-1) ?? 0;
        if (targetLeafIdx > fromIdx) {
          insertAtLeaf(targetLeafIdx, dropPt.offset);
          tx.removeNodes(targetBlockPath, fromIdx, 1, ctx.root);
        } else {
          tx.removeNodes(targetBlockPath, fromIdx, 1, ctx.root);
          insertAtLeaf(targetLeafIdx, dropPt.offset);
        }
        normalizeInlineBlockChildren(ctx, tx, targetBlockPath);
      } else {
        insertAtLeaf(targetLeafIdx, dropPt.offset);
        normalizeInlineBlockChildren(ctx, tx, targetBlockPath);
        if (sameEditor && fromPath && fromPath.length >= 2) {
          const srcBlockPath = fromPath.slice(0, -1);
          tx.removeNodes(srcBlockPath, fromPath.at(-1) ?? 0, 1, ctx.root);
          normalizeInlineBlockChildren(ctx, tx, srcBlockPath);
        }
      }
    },
    { merge: false, origin: 'dom:drag-drop' }
  );
  ctx.editable.focus({ preventScroll: true });
  ctx.syncSelectionToDOM();
}

const updateDropCursor: DomRichFeaturesModule['updateDropCursor'] = ({
  clearDropCursor,
  clientX,
  clientY,
  doc,
  editable,
  getAttr,
  targetEl,
}) => {
  if (!targetEl) {
    clearDropCursor();
    return;
  }
  const targetRect = targetEl.getBoundingClientRect();
  if (targetRect.width <= 0 || targetRect.height <= 0) {
    clearDropCursor();
    return;
  }
  const rootRect = editable.getBoundingClientRect();
  const rawScaleX =
    editable.offsetWidth > 0 ? rootRect.width / editable.offsetWidth : 1;
  const rawScaleY =
    editable.offsetHeight > 0 ? rootRect.height / editable.offsetHeight : 1;
  const scaleX = Number.isFinite(rawScaleX) && rawScaleX > 0 ? rawScaleX : 1;
  const scaleY = Number.isFinite(rawScaleY) && rawScaleY > 0 ? rawScaleY : 1;
  const localX = (value: number) =>
    (value - rootRect.left) / scaleX +
    editable.scrollLeft -
    editable.clientLeft;
  const localY = (value: number) =>
    (value - rootRect.top) / scaleY + editable.scrollTop - editable.clientTop;
  const isInlineVoid = getAttr(targetEl, 'data-editor-inline') === 'true';
  const thickness = 2 / (isInlineVoid ? scaleX : scaleY);
  const isBefore = isInlineVoid
    ? clientX - targetRect.left < targetRect.right - clientX
    : clientY - targetRect.top < targetRect.bottom - clientY;

  const rect = isInlineVoid
    ? {
        height: targetRect.height / scaleY,
        left:
          localX(isBefore ? targetRect.left : targetRect.right) - thickness / 2,
        top: localY(targetRect.top),
        width: thickness,
      }
    : {
        height: thickness,
        left: localX(targetRect.left),
        top:
          localY(isBefore ? targetRect.top : targetRect.bottom) - thickness / 2,
        width: targetRect.width / scaleX,
      };

  let cursor = editable.querySelector<HTMLElement>('[data-editor-drop-cursor]');
  if (!cursor) {
    cursor = doc.createElement('span');
    cursor.setAttribute('aria-hidden', 'true');
    cursor.setAttribute('contenteditable', 'false');
    cursor.setAttribute('data-editor-drop-cursor', 'true');
    cursor.setAttribute('data-editor-root-chrome-ignore', 'true');
    editable.appendChild(cursor);
  }
  Object.assign(cursor.style, {
    backgroundColor: 'rgb(37, 99, 235)',
    borderRadius: '2px',
    display: 'block',
    height: `${rect.height}px`,
    left: `${rect.left}px`,
    margin: '0',
    pointerEvents: 'none',
    position: 'absolute',
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    zIndex: '2',
  });
};

function findActiveDragScrollContainer(
  doc: Document,
  editable: HTMLElement
): HTMLElement | null {
  const winObj = doc.defaultView;
  let cur: HTMLElement | null = editable;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    const ov = winObj?.getComputedStyle?.(cur)?.overflowY;
    if (
      (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
      cur.scrollHeight > cur.clientHeight + 1
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function getVisibleDragScrollBounds(
  doc: Document,
  container: HTMLElement
): { readonly bottom: number; readonly top: number } | null {
  const rect = container.getBoundingClientRect?.();
  if (!rect || rect.height <= 0) return null;
  const winObj = doc.defaultView;
  let top = Math.max(rect.top, 0);
  let bottom =
    winObj && winObj.innerHeight > 0
      ? Math.min(rect.bottom, winObj.innerHeight)
      : rect.bottom;
  let ancestor = container.parentElement;
  while (
    ancestor &&
    ancestor !== doc.body &&
    ancestor !== doc.documentElement
  ) {
    const ov = winObj?.getComputedStyle?.(ancestor)?.overflowY;
    if (
      ov === 'auto' ||
      ov === 'clip' ||
      ov === 'hidden' ||
      ov === 'overlay' ||
      ov === 'scroll'
    ) {
      const aRect = ancestor.getBoundingClientRect?.();
      if (aRect) {
        top = Math.max(top, aRect.top);
        bottom = Math.min(bottom, aRect.bottom);
      }
    }
    ancestor = ancestor.parentElement;
  }
  return bottom > top ? { bottom, top } : null;
}

function computeDragAutoScrollDelta(
  state: RichAutoScrollState,
  direction: -1 | 1,
  intensity: number,
  now: number
): number {
  const elapsed =
    state.direction === direction && state.lastTime > 0
      ? now - state.lastTime
      : Number.POSITIVE_INFINITY;
  const isContinuous = elapsed > 0 && elapsed <= 200;
  const dt = isContinuous ? Math.min(elapsed, 64) : 1000 / 60;
  const carry = isContinuous ? state.remainder : 0;
  const exact = direction * intensity * (28 * 60) * (dt / 1000) + carry;
  const truncated = Math.trunc(exact);
  const delta = truncated === 0 ? direction : truncated;
  state.direction = direction;
  state.lastTime = now;
  state.remainder = truncated === 0 ? 0 : exact - truncated;
  return delta;
}

const handlePointerMoveEdgeScroll: DomRichFeaturesModule['handlePointerMoveEdgeScroll'] =
  ({
    applyClampedSelection,
    doc,
    editable,
    isDestroyed,
    ps,
    resolveCaretPointFromCoords,
    state,
    stopDragAutoScroll,
  }) => {
    const step = (timestamp?: number) => {
      state.rafId = null;
      if (
        isDestroyed() ||
        !ps.pointerDownInEditable ||
        !ps.pointerDownDragAnchor
      ) {
        return;
      }
      const now = typeof timestamp === 'number' ? timestamp : performance.now();
      const container = findActiveDragScrollContainer(doc, editable);
      const winObj = doc.defaultView;
      let delta = 0;
      let clampedY = ps.lastDragClientY;
      if (container) {
        const box = getVisibleDragScrollBounds(doc, container);
        if (!box) return;
        const edgeSize = Math.min(48, (box.bottom - box.top) / 2);
        if (edgeSize <= 0) return;
        const topDist = ps.lastDragClientY - box.top;
        const bottomDist = box.bottom - ps.lastDragClientY;
        if (topDist < edgeSize && container.scrollTop > 0) {
          delta = computeDragAutoScrollDelta(
            state,
            -1,
            1 - Math.max(0, topDist) / edgeSize,
            now
          );
          clampedY = Math.max(box.top + 4, ps.lastDragClientY);
        } else if (
          bottomDist < edgeSize &&
          container.scrollTop + container.clientHeight <
            container.scrollHeight - 1
        ) {
          delta = computeDragAutoScrollDelta(
            state,
            1,
            1 - Math.max(0, bottomDist) / edgeSize,
            now
          );
          clampedY = Math.min(box.bottom - 4, ps.lastDragClientY);
        }
        if (delta === 0) {
          stopDragAutoScroll();
          return;
        }
        const beforeTop = container.scrollTop;
        container.scrollTop = Math.max(
          0,
          Math.min(
            container.scrollHeight - container.clientHeight,
            beforeTop + delta
          )
        );
        if (container.scrollTop !== beforeTop) {
          const nextFocus = resolveCaretPointFromCoords(
            ps.lastDragClientX,
            clampedY
          );
          if (nextFocus) {
            applyClampedSelection(ps.pointerDownDragAnchor, nextFocus);
          }
          if (typeof globalThis.requestAnimationFrame === 'function') {
            state.rafId = globalThis.requestAnimationFrame(step);
          }
        }
        return;
      }
      if (winObj && winObj.innerHeight > 0) {
        const scrollingEl = doc.scrollingElement as HTMLElement | null;
        if (
          !scrollingEl ||
          scrollingEl.scrollHeight <= winObj.innerHeight + 1
        ) {
          return;
        }
        const edgeSize = Math.min(48, winObj.innerHeight / 2);
        const topDist = ps.lastDragClientY;
        const bottomDist = winObj.innerHeight - ps.lastDragClientY;
        if (topDist < edgeSize && winObj.scrollY > 0) {
          delta = computeDragAutoScrollDelta(
            state,
            -1,
            1 - Math.max(0, topDist) / edgeSize,
            now
          );
          clampedY = Math.max(4, ps.lastDragClientY);
        } else if (
          bottomDist < edgeSize &&
          winObj.scrollY + winObj.innerHeight < scrollingEl.scrollHeight - 1
        ) {
          delta = computeDragAutoScrollDelta(
            state,
            1,
            1 - Math.max(0, bottomDist) / edgeSize,
            now
          );
          clampedY = Math.min(winObj.innerHeight - 4, ps.lastDragClientY);
        }
        if (delta === 0) {
          stopDragAutoScroll();
          return;
        }
        const beforeY = winObj.scrollY;
        winObj.scrollBy(0, delta);
        if (winObj.scrollY !== beforeY) {
          const nextFocus = resolveCaretPointFromCoords(
            ps.lastDragClientX,
            clampedY
          );
          if (nextFocus) {
            applyClampedSelection(ps.pointerDownDragAnchor, nextFocus);
          }
          if (typeof globalThis.requestAnimationFrame === 'function') {
            state.rafId = globalThis.requestAnimationFrame(step);
          }
        }
      }
    };

    const container = findActiveDragScrollContainer(doc, editable);
    let inEdgeBand = false;
    if (container) {
      const box = getVisibleDragScrollBounds(doc, container);
      if (box) {
        const edgeSize = Math.min(48, (box.bottom - box.top) / 2);
        inEdgeBand =
          (ps.lastDragClientY - box.top < edgeSize &&
            container.scrollTop > 0) ||
          (box.bottom - ps.lastDragClientY < edgeSize &&
            container.scrollTop + container.clientHeight <
              container.scrollHeight - 1);
      }
    } else if (doc.defaultView && doc.defaultView.innerHeight > 0) {
      const winObj = doc.defaultView;
      const scrollingEl = doc.scrollingElement as HTMLElement | null;
      if (scrollingEl && scrollingEl.scrollHeight > winObj.innerHeight + 1) {
        const edgeSize = Math.min(48, winObj.innerHeight / 2);
        inEdgeBand =
          (ps.lastDragClientY < edgeSize && winObj.scrollY > 0) ||
          (winObj.innerHeight - ps.lastDragClientY < edgeSize &&
            winObj.scrollY + winObj.innerHeight < scrollingEl.scrollHeight - 1);
      }
    }
    if (inEdgeBand) {
      if (
        state.rafId === null &&
        typeof globalThis.requestAnimationFrame === 'function'
      ) {
        state.rafId = globalThis.requestAnimationFrame(step);
      }
    } else {
      stopDragAutoScroll();
    }
  };

function isCaptionElementVisible(
  doc: Document,
  editable: HTMLElement,
  captionEl: HTMLElement | null,
  stopAt: HTMLElement | null
): boolean {
  if (!captionEl || !captionEl.isConnected) return false;
  const win = doc.defaultView;
  let cur: HTMLElement | null = captionEl;
  while (cur && cur !== stopAt && cur !== editable) {
    if (cur.hidden || cur.hasAttribute('hidden')) return false;
    if (typeof win?.getComputedStyle === 'function') {
      const cs = win.getComputedStyle(cur);
      if (
        cs.display === 'none' ||
        cs.visibility === 'hidden' ||
        cs.contentVisibility === 'hidden'
      ) {
        return false;
      }
    }
    cur = cur.parentElement;
  }
  if (typeof win?.getComputedStyle === 'function') {
    const cs = win.getComputedStyle(captionEl);
    if (cs.position !== 'fixed') {
      const rect = captionEl.getBoundingClientRect?.();
      if (rect && rect.width === 0 && rect.height === 0) {
        const hostRect = (stopAt ?? editable).getBoundingClientRect?.();
        if (hostRect && (hostRect.width > 0 || hostRect.height > 0)) {
          return false;
        }
      }
    }
  }
  return true;
}

function handleSetRootMemberArrow(
  ctx: RichSetRootArrowCtx,
  event: KeyboardEvent
): boolean {
  const domSel = ctx.getDomSel();
  const hintIdx = ctx.getSelectionHintIdx();
  const liveAnchor =
    domSel?.anchorNode &&
    ctx.inEditable(domSel.anchorNode) &&
    !ctx.isForeign(domSel.anchorNode)
      ? ctx.fromDOMPoint(
          ctx.editable,
          ctx.getBlock,
          domSel.anchorNode,
          domSel.anchorOffset,
          hintIdx
        )
      : (ctx.getActiveSelection()?.anchor ?? null);
  const liveFocus =
    domSel?.focusNode &&
    ctx.inEditable(domSel.focusNode) &&
    !ctx.isForeign(domSel.focusNode)
      ? ctx.fromDOMPoint(
          ctx.editable,
          ctx.getBlock,
          domSel.focusNode,
          domSel.focusOffset,
          liveAnchor?.path[0] ?? hintIdx
        )
      : (ctx.getActiveSelection()?.focus ?? null);
  if (!liveAnchor || !liveFocus) return false;
  const memberIdx = liveAnchor.path[0];
  const memberStart = ctx.getMemberEdgePoint(memberIdx, false);
  const memberEnd = ctx.getMemberEdgePoint(memberIdx, true);
  const collapsed = ctx.comparePoints(liveAnchor, liveFocus) === 0;
  const isBackwardKey =
    event.key === 'ArrowUp' ||
    event.key === 'ArrowLeft' ||
    event.key === 'PageUp';
  const isForwardKey =
    event.key === 'ArrowDown' ||
    event.key === 'ArrowRight' ||
    event.key === 'PageDown';
  if (
    memberStart &&
    isBackwardKey &&
    ctx.comparePoints(liveFocus, memberStart) <= 0 &&
    (event.shiftKey || collapsed)
  ) {
    // native-override: clamp backward arrow navigation at isolated member start boundary
    event.preventDefault();
    ctx.ps.pendingKeyNavClamp = null;
    return true;
  }
  if (
    memberEnd &&
    isForwardKey &&
    ctx.comparePoints(liveFocus, memberEnd) >= 0 &&
    (event.shiftKey || collapsed)
  ) {
    // native-override: clamp forward arrow navigation at isolated member end boundary
    event.preventDefault();
    ctx.ps.pendingKeyNavClamp = null;
    return true;
  }
  ctx.ps.pendingKeyNavClamp = {
    anchor: liveAnchor,
    memberIdx,
    shiftKey: event.shiftKey,
  };
  return false;
}

const TRAILING_CLICK_DRAG_DISTANCE = 4;

function isScrollbarClick(
  element: HTMLElement,
  clientX: number,
  clientY: number
): boolean {
  const box = element.getBoundingClientRect();
  const scaleX =
    element.offsetWidth && Math.abs(box.width - element.offsetWidth) >= 1
      ? box.width / element.offsetWidth
      : 1;
  const scaleY =
    element.offsetHeight && Math.abs(box.height - element.offsetHeight) >= 1
      ? box.height / element.offsetHeight
      : 1;
  const x = (clientX - box.left) / scaleX - element.clientLeft;
  const y = (clientY - box.top) / scaleY - element.clientTop;
  return (
    (element.scrollHeight > element.clientHeight &&
      (x < 0 || x >= element.clientWidth)) ||
    (element.scrollWidth > element.clientWidth && y >= element.clientHeight)
  );
}

function captureBottomPaddingPointerDown(
  ctx: InputPointerDragContext,
  event: Event
): PendingBottomPaddingClick {
  const mEv = event as MouseEvent;
  const hasTrailingBlock =
    ctx.editor.kit.pluginsByKey.has('trailingBlock') &&
    !ctx.editor.kit.pluginsByKey.has('singleBlock');
  if (
    !hasTrailingBlock ||
    ctx.isReadOnly() ||
    ctx.isSetRoot() ||
    event.defaultPrevented ||
    ctx.editable.hasAttribute('data-editor-marquee-active') ||
    event.target !== ctx.editable ||
    mEv.button !== 0 ||
    mEv.detail > 1 ||
    mEv.shiftKey ||
    mEv.ctrlKey ||
    mEv.metaKey ||
    mEv.altKey ||
    isScrollbarClick(ctx.editable, mEv.clientX, mEv.clientY)
  ) {
    return { eligible: false };
  }
  const totalBlocks = ctx.editor.read.blockCount(ctx.root);
  if (totalBlocks > 0) {
    const lastBlockEl = ctx.slotView.getBlockElement(totalBlocks - 1);
    if (lastBlockEl && lastBlockEl.isConnected) {
      const lastRect = lastBlockEl.getBoundingClientRect();
      if (
        (lastRect.height > 0 || lastRect.width > 0) &&
        mEv.clientY > lastRect.bottom + 2
      ) {
        return { eligible: true, x: mEv.clientX, y: mEv.clientY };
      }
    }
  }
  return { eligible: false };
}

function handleBottomPaddingPointerUp(
  ctx: InputPointerDragContext,
  rawEvent: Event,
  pendingPadding: PendingBottomPaddingClick,
  wasMarqueeDrag: boolean
): boolean {
  if (!pendingPadding.eligible) return false;
  const {
    commitCollapsedSelection,
    compLease,
    editable,
    editor,
    findLastLeafPoint,
    getBlock,
    getDefaultParagraphType,
    getDomSel,
    inEditable,
    isSetRoot,
    ps,
    root,
    syncSelectionToDOM,
  } = ctx;
  const upEv = rawEvent as MouseEvent;
  const movedTooFar =
    typeof upEv.clientX === 'number' &&
    typeof upEv.clientY === 'number' &&
    Math.max(
      Math.abs(upEv.clientX - pendingPadding.x),
      Math.abs(upEv.clientY - pendingPadding.y)
    ) >= TRAILING_CLICK_DRAG_DISTANCE;
  const rejectedByEvent =
    upEv.defaultPrevented ||
    (typeof upEv.button === 'number' && upEv.button !== 0) ||
    upEv.shiftKey ||
    upEv.ctrlKey ||
    upEv.metaKey ||
    upEv.altKey ||
    (upEv.target !== null && upEv.target !== editable);
  const curDomSel = getDomSel();
  const hasExpandedDomSel = Boolean(
    curDomSel &&
    curDomSel.rangeCount > 0 &&
    !curDomSel.isCollapsed &&
    curDomSel.anchorNode &&
    inEditable(curDomSel.anchorNode)
  );
  const hasTrailingBlock =
    editor.kit.pluginsByKey.has('trailingBlock') &&
    !editor.kit.pluginsByKey.has('singleBlock');
  if (
    !hasTrailingBlock ||
    rejectedByEvent ||
    wasMarqueeDrag ||
    movedTooFar ||
    hasExpandedDomSel ||
    ctx.isReadOnly() ||
    isSetRoot() ||
    compLease.active
  ) {
    return false;
  }
  const totalBlocks = editor.read.blockCount(root);
  if (totalBlocks <= 0) return false;
  const lastIdx = totalBlocks - 1;
  const lastBlock = getBlock(lastIdx);
  const defaultParaType = getDefaultParagraphType();
  const resetPs = () => {
    ps.pointerDownInEditable = false;
    ps.pointerDownSelectedObject = false;
    ps.objectSelectPointerEvent = null;
    ps.pointerDownShiftKey = false;
    ps.pointerDownInDoc = false;
    ps.pointerAnchorMemberIdx = null;
    ps.pointerDownTableAnchor = null;
    ps.pointerDownDragAnchor = null;
  };
  const isTrailingEmptyPlainPara = Boolean(
    lastBlock &&
    isElementNode(lastBlock) &&
    lastBlock.type === defaultParaType &&
    !lastBlock.listType &&
    !lastBlock.listStyleType &&
    !lastBlock.indent &&
    !lastBlock.align &&
    lastBlock.children.length === 1 &&
    isTextNode(lastBlock.children[0]) &&
    lastBlock.children[0].text.length === 0
  );
  if (isTrailingEmptyPlainPara) {
    resetPs();
    editor.tx(
      (tx) => {
        commitCollapsedSelection(tx, { offset: 0, path: [lastIdx, 0] });
      },
      { origin: 'dom:selection', save: false }
    );
    editable.focus({ preventScroll: true });
    syncSelectionToDOM(undefined, true);
    return true;
  }
  const authoredView = getEditorViewAuthored(editor);
  const authoredPort = authoredView
    ? undefined
    : (editor.getPort(AuthoredPolicyPort) as
        | {
            readonly getMode?: () => 'editing' | 'suggesting';
            readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
          }
        | undefined);
  const authoredViewMode = authoredPort?.getViewMode?.();
  const isAuthoredPreview = authoredView
    ? 'preview' in authoredView && authoredView.preview !== undefined
    : authoredViewMode === 'accepted' || authoredViewMode === 'proposed';
  const isAuthoredPropose = authoredView
    ? !isAuthoredPreview &&
      'intent' in authoredView &&
      authoredView.intent === 'propose'
    : !isAuthoredPreview && authoredPort?.getMode?.() === 'suggesting';
  if (isAuthoredPropose && lastBlock) {
    const endPoint = findLastLeafPoint(lastBlock, [lastIdx]);
    resetPs();
    editor.tx(
      (tx) => {
        commitCollapsedSelection(tx, endPoint);
      },
      { origin: 'dom:selection', save: false }
    );
    editable.focus({ preventScroll: true });
    syncSelectionToDOM(undefined, true);
    return true;
  }
  if (!isAuthoredPreview) {
    const newIdx = totalBlocks;
    resetPs();
    editor.tx(
      (tx) => {
        tx.insertNodes(
          [],
          newIdx,
          [{ children: [{ text: '' }], type: defaultParaType }],
          root
        );
        commitCollapsedSelection(tx, { offset: 0, path: [newIdx, 0] });
      },
      { merge: false, origin: 'dom:padding-click' }
    );
    editable.focus({ preventScroll: true });
    syncSelectionToDOM(undefined, true);
    return true;
  }
  return false;
}

function handleCodeBlockPointerDown(
  ctx: InputPointerDragContext,
  event: Event,
  mouseEv: MouseEvent,
  resolveCodeBlockLineClickPointFn: (
    x: number,
    y: number,
    blockIdx: number,
    blockNode: ElementNode
  ) => Point | null
): boolean {
  const {
    commitCollapsedSelection,
    editable,
    editor,
    findEnclosingBlockEl,
    foreignSurfaces,
    getBlock,
    getDomSel,
    getSelectionHintIdx,
    inEditable,
    isCodeBlockType,
    isInsideNestedEditorRoot,
    ps,
    syncSelectionToDOM,
  } = ctx;
  if (
    mouseEv.detail !== 1 ||
    mouseEv.shiftKey ||
    mouseEv.ctrlKey ||
    mouseEv.metaKey ||
    mouseEv.altKey ||
    !(event.target instanceof Node) ||
    !inEditable(event.target) ||
    foreignSurfaces.contains(event.target) ||
    isInsideNestedEditorRoot(editable, event.target)
  ) {
    return false;
  }
  if (mouseEv.button === 2) {
    const domSelNow = getDomSel();
    if (
      !domSelNow ||
      domSelNow.rangeCount === 0 ||
      domSelNow.isCollapsed ||
      !domSelNow.anchorNode ||
      !inEditable(domSelNow.anchorNode)
    ) {
      return false;
    }
    const domSelRange = readDOMSelectionRange(domSelNow);
    const rangeRects = domSelRange
      ? Array.from(domSelRange.getClientRects())
      : [];
    const insideExpanded = rangeRects.some(
      (r) =>
        mouseEv.clientX >= r.left &&
        mouseEv.clientX <= r.right &&
        mouseEv.clientY >= r.top &&
        mouseEv.clientY <= r.bottom
    );
    if (insideExpanded) return false;
  } else if (mouseEv.button !== 0) {
    return false;
  }
  const codeBlockEl = findEnclosingBlockEl(
    editable,
    event.target,
    getSelectionHintIdx()
  );
  if (!codeBlockEl || typeof codeBlockEl.__edBlockIdx !== 'number') {
    return false;
  }
  const codeBlockIdx = codeBlockEl.__edBlockIdx;
  const codeBlockNode = getBlock(codeBlockIdx);
  if (
    !codeBlockNode ||
    !isElementNode(codeBlockNode) ||
    !isCodeBlockType(codeBlockNode.type)
  ) {
    return false;
  }
  const snappedCodePt = resolveCodeBlockLineClickPointFn(
    mouseEv.clientX,
    mouseEv.clientY,
    codeBlockIdx,
    codeBlockNode
  );
  if (!snappedCodePt) return false;
  ps.pointerDownInEditable = true;
  ps.pendingKeyNavClamp = null;
  ps.focusNonTextGuardUntil = 0;
  if (mouseEv.button === 0) {
    // native-override: clicking past code-block line end snaps caret to logical line end in model
    mouseEv.preventDefault();
  }
  editor.tx(
    (tx) => {
      commitCollapsedSelection(tx, snappedCodePt);
    },
    { origin: 'dom:selection', save: false }
  );
  editable.focus({ preventScroll: true });
  syncSelectionToDOM();
  return true;
}

function handleObjectBlockPointerDown(
  ctx: InputPointerDragContext,
  event: Event,
  mouseEv: MouseEvent,
  resolveVoidElementPath: (el: HTMLElement) => Path | null
): boolean {
  const {
    ATTR_NODE,
    ATTR_WIDGET_KEY,
    commitObjectNodeSelection,
    doc,
    editable,
    editor,
    findEnclosingBlockEl,
    foreignSurfaces,
    getAttr,
    getBlock,
    getDomSel,
    getSelectionHintIdx,
    hasAttr,
    inEditable,
    isInsideNestedEditorRoot,
    isObjectBlock,
    ps,
    readNode,
    setCachedDomSel,
    syncSelectionToDOM,
  } = ctx;
  const clickTargetNode = event.target instanceof Node ? event.target : null;
  const clickTargetEl =
    clickTargetNode instanceof HTMLElement
      ? clickTargetNode
      : (clickTargetNode?.parentElement ?? null);
  if (
    !clickTargetEl ||
    !inEditable(clickTargetEl) ||
    isInsideNestedEditorRoot(editable, clickTargetEl) ||
    foreignSurfaces.contains(clickTargetEl)
  ) {
    return false;
  }
  const clickedBlockEl = findEnclosingBlockEl(
    editable,
    clickTargetEl,
    getSelectionHintIdx()
  );
  if (!clickedBlockEl || typeof clickedBlockEl.__edBlockIdx !== 'number') {
    return false;
  }
  const clickedBlockIdx = clickedBlockEl.__edBlockIdx;
  const clickedBlockNode = getBlock(clickedBlockIdx);
  let objBlockPath: Path | null = null;
  let objBlockEl: HTMLElement | null = null;
  if (isObjectBlock(clickedBlockNode)) {
    objBlockPath = [clickedBlockIdx];
    objBlockEl = clickedBlockEl;
  } else if (clickedBlockNode && isElementNode(clickedBlockNode)) {
    let scan: HTMLElement | null = clickTargetEl;
    while (scan && scan !== clickedBlockEl) {
      if (
        hasAttr(scan, ATTR_WIDGET_KEY) ||
        getAttr(scan, ATTR_NODE) === 'element'
      ) {
        const candPath = resolveVoidElementPath(scan);
        const candNode = candPath ? readNode(candPath) : null;
        if (candPath && isObjectBlock(candNode)) {
          objBlockPath = candPath;
          objBlockEl = scan;
          break;
        }
      }
      scan = scan.parentElement;
    }
  }
  if (!objBlockPath || !objBlockEl) return false;
  const captionEl =
    objBlockEl.querySelector<HTMLElement>('figcaption') ??
    objBlockEl.querySelector<HTMLElement>('[data-widget-content="true"]');
  const inVisibleCaption = Boolean(
    captionEl &&
    captionEl.contains(clickTargetEl) &&
    isCaptionElementVisible(doc, editable, captionEl, objBlockEl)
  );
  const isInteractiveControl = Boolean(
    clickTargetEl.closest(
      'button, input, textarea, select, a, [role="button"], [role="menuitem"], [data-toolbar]'
    )
  );
  const isMediaPlayer = Boolean(clickTargetEl.closest('audio, video'));
  const isResizeOrDraggable = Boolean(
    clickTargetEl.closest(
      '[data-resize-handle], [role="separator"], [draggable="true"]'
    )
  );
  if (inVisibleCaption || isInteractiveControl) return false;
  ps.pointerDownInEditable = true;
  ps.pointerDownSelectedObject = true;
  ps.objectSelectPointerEvent = event;
  ps.pendingKeyNavClamp = null;
  ps.focusNonTextGuardUntil = performance.now() + 300;
  const targetObjPath = objBlockPath;
  if (!isResizeOrDraggable || isMediaPlayer) {
    // native-override: clicking object block selects node in model without triggering native text caret or browser media focus steal
    mouseEv.preventDefault();
  }
  editor.tx(
    (tx) => {
      commitObjectNodeSelection(tx, targetObjPath);
    },
    { origin: 'dom:selection', save: false }
  );
  editable.focus({ preventScroll: true });
  const domSel = getDomSel();
  if (
    domSel &&
    domSel.rangeCount > 0 &&
    ((domSel.anchorNode && inEditable(domSel.anchorNode)) ||
      (domSel.focusNode && inEditable(domSel.focusNode)))
  ) {
    ps.suppressSelectionSync = true;
    try {
      clearDOMSelection(domSel);
      setCachedDomSel(null, 0, null, 0);
    } finally {
      ps.suppressSelectionSync = false;
    }
  }
  syncSelectionToDOM();
  return true;
}

function handleTrailingInlinePointerDown(
  ctx: InputPointerDragContext,
  event: Event,
  mouseEv: MouseEvent
): boolean {
  if (
    mouseEv.detail !== 1 ||
    mouseEv.shiftKey ||
    !(event.target instanceof HTMLElement)
  ) {
    return false;
  }
  const {
    commitCollapsedSelection,
    editable,
    editor,
    findEnclosingBlockEl,
    getAttr,
    getBlock,
    getSelectionHintIdx,
    isElOrWidgetDom,
    isForeign,
    isInlineTypeName,
    isSchemaInline,
    ps,
    syncSelectionToDOM,
  } = ctx;
  let blockEl = findEnclosingBlockEl(
    editable,
    event.target,
    getSelectionHintIdx()
  );
  if (!blockEl && event.target === editable) {
    let closestEl: EditorDomElement | null = null;
    let closestDist = Number.POSITIVE_INFINITY;
    const hintIdx = getSelectionHintIdx();
    for (const kid of Array.from(editable.children)) {
      if (isForeign(kid)) continue;
      const targetKid =
        getAttr(kid, 'data-virtual-slot') === 'true' &&
        typeof (kid as EditorDomElement).__edBlockIdx !== 'number'
          ? kid.firstElementChild
          : kid;
      if (
        !targetKid ||
        (!isElOrWidgetDom(targetKid) &&
          typeof (targetKid as EditorDomElement).__edBlockIdx !== 'number')
      ) {
        continue;
      }
      const candidate = findEnclosingBlockEl(editable, targetKid, hintIdx);
      if (!candidate || typeof candidate.__edBlockIdx !== 'number') continue;
      const rect = candidate.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (
        mouseEv.clientY >= rect.top - 4 &&
        mouseEv.clientY <= rect.bottom + 4
      ) {
        blockEl = candidate;
        break;
      }
      const dist =
        mouseEv.clientY < rect.top
          ? rect.top - mouseEv.clientY
          : mouseEv.clientY - rect.bottom;
      if (dist < closestDist) {
        closestDist = dist;
        closestEl = candidate;
      }
    }
    if (!blockEl) blockEl = closestEl;
  }
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return false;
  const blockIdx = blockEl.__edBlockIdx;
  const blockNode = getBlock(blockIdx);
  if (
    !blockNode ||
    !isElementNode(blockNode) ||
    blockNode.children.length < 2
  ) {
    return false;
  }
  const lastIdx = blockNode.children.length - 1;
  const lastChild = blockNode.children[lastIdx];
  const prevChild = blockNode.children[lastIdx - 1];
  if (
    !isTextNode(lastChild) ||
    lastChild.text.length !== 0 ||
    !isElementNode(prevChild) ||
    !isInlineTypeName(prevChild.type, isSchemaInline)
  ) {
    return false;
  }
  const container = getContentContainer(blockEl);
  const inlineEls = Array.from(container.children).filter(
    (ch): ch is HTMLElement => isElOrWidgetDom(ch)
  );
  const lastInlineEl = inlineEls.at(-1);
  if (!lastInlineEl || lastInlineEl.contains(event.target)) return false;
  const measureRect = (el: HTMLElement): DOMRect | null => {
    const rects = el.getClientRects();
    if (rects.length > 0) {
      const r = rects.item(rects.length - 1);
      if (r && (r.width > 0 || r.height > 0)) return r;
    }
    const br = el.getBoundingClientRect();
    return br.width > 0 || br.height > 0 ? br : null;
  };
  const innerInlineEl = lastInlineEl.querySelector<HTMLElement>(
    'a, [data-editor-node="element"]'
  );
  const lastRect =
    measureRect(lastInlineEl) ??
    (innerInlineEl ? measureRect(innerInlineEl) : null);
  const clickedAfterTrailingInline =
    lastRect !== null &&
    (mouseEv.clientY > lastRect.bottom ||
      (mouseEv.clientX >= lastRect.right &&
        mouseEv.clientY >= lastRect.top - 4 &&
        mouseEv.clientY <= lastRect.bottom + 4));
  if (!clickedAfterTrailingInline) return false;
  const targetPt: Point = { offset: 0, path: [blockIdx, lastIdx] };
  ps.pointerDownInEditable = true;
  ps.pendingKeyNavClamp = null;
  ps.focusNonTextGuardUntil = 0;
  // native-override: clicking past trailing inline element lands caret in trailing empty text leaf in model
  mouseEv.preventDefault();
  editor.tx(
    (tx) => {
      commitCollapsedSelection(tx, targetPt);
    },
    { origin: 'dom:selection', save: false }
  );
  editable.focus({ preventScroll: true });
  syncSelectionToDOM();
  return true;
}

function extendDragOntoBlockVoid(
  ctx: InputPointerDragContext,
  rawEvent: Event
): boolean {
  const {
    applyClampedSelection,
    doc,
    editable,
    findEnclosingBlockEl,
    findFirstLeafPath,
    getBlock,
    getSelectionHintIdx,
    inEditable,
    isInlineTypeName,
    isSchemaInline,
    isSetRoot,
    isVoidBlock,
    ps,
  } = ctx;
  if (!ps.pointerDownInEditable || !ps.pointerDownDragAnchor || isSetRoot()) {
    return false;
  }
  const resolveVoidBlockIdx = (node: Node | null): number | null => {
    if (!node || !inEditable(node)) return null;
    const blockEl = findEnclosingBlockEl(editable, node, getSelectionHintIdx());
    if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
    const idx = blockEl.__edBlockIdx;
    if (idx === ps.pointerDownDragAnchor?.path[0]) return null;
    const blockNode = getBlock(idx);
    if (
      !blockNode ||
      !isElementNode(blockNode) ||
      !isVoidBlock(blockNode) ||
      isInlineTypeName(blockNode.type, isSchemaInline)
    ) {
      return null;
    }
    return idx;
  };
  const ev = rawEvent as MouseEvent;
  let targetIdx = resolveVoidBlockIdx(
    rawEvent.target instanceof Node ? rawEvent.target : null
  );
  if (
    targetIdx === null &&
    typeof ev.clientX === 'number' &&
    typeof ev.clientY === 'number' &&
    typeof doc.elementFromPoint === 'function'
  ) {
    targetIdx = resolveVoidBlockIdx(
      doc.elementFromPoint(ev.clientX, ev.clientY)
    );
  }
  if (targetIdx === null) return false;
  const blockNode = getBlock(targetIdx);
  if (!blockNode || !isElementNode(blockNode)) return false;
  applyClampedSelection(ps.pointerDownDragAnchor, {
    offset: 0,
    path: findFirstLeafPath(blockNode.children, [targetIdx]),
  });
  return true;
}

function handleDraggableInlineVoidPointerUp(
  ctx: InputPointerDragContext,
  pendingInlineVoid: {
    readonly targetEl: HTMLElement;
    readonly voidPath: Path;
  },
  hasActiveDrag: boolean,
  resolveVoidElementPath: (el: HTMLElement) => Path | null
): void {
  const {
    commitCollapsedSelection,
    editable,
    editor,
    findFirstLeafPath,
    ps,
    readNode,
    syncSelectionToDOM,
  } = ctx;
  ps.pointerDownInEditable = false;
  ps.pointerDownSelectedObject = false;
  ps.hasDragClientPos = false;
  ps.objectSelectPointerEvent = null;
  ps.pointerDownShiftKey = false;
  ps.pointerDownInDoc = false;
  ps.pointerAnchorMemberIdx = null;
  ps.pointerDownTableAnchor = null;
  ps.pointerDownDragAnchor = null;
  ps.touchPointerDownInEditable = false;
  if (!hasActiveDrag && pendingInlineVoid.targetEl.isConnected) {
    const livePath =
      resolveVoidElementPath(pendingInlineVoid.targetEl) ??
      pendingInlineVoid.voidPath;
    const liveNode = readNode(livePath);
    if (liveNode && isElementNode(liveNode)) {
      ps.pendingKeyNavClamp = null;
      ps.focusNonTextGuardUntil = 0;
      editor.tx(
        (tx) => {
          commitCollapsedSelection(tx, {
            offset: 0,
            path: findFirstLeafPath(liveNode.children, livePath),
          });
        },
        { origin: 'dom:selection', save: false }
      );
      editable.focus({ preventScroll: true });
      if (!ctx.isReadOnly()) {
        syncSelectionToDOM();
      }
    }
  }
}

const BIDI_RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFD\uFE70-\uFEFC]/;

function findWordBackwardStartRich(text: string, offset: number): number {
  let i = offset;
  while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
  while (i > 0 && !/\s/.test(text[i - 1])) i -= 1;
  return i;
}

function handleBeforeInputTranspose(
  ctx: InputKeydownAdvancedContext,
  event: InputEvent,
  isRange: boolean
): void {
  // native-override: transpose adjacent characters through model transaction so marks and selection stay canonical
  event.preventDefault();
  ctx.markBeforeInputHandled();
  if (isRange) return;
  const pt = ctx.getActiveTextPoint();
  if (!pt) return;
  const leaf = ctx.readNode(pt.path);
  if (!leaf || !isTextNode(leaf) || leaf.text.length < 2 || pt.offset <= 0) {
    return;
  }
  let firstStart: number;
  let splitOff: number;
  let secondEnd: number;
  if (pt.offset < leaf.text.length) {
    const backStep = ctx.codePointStep(leaf.text, pt.offset, false);
    const fwdStep = ctx.codePointStep(leaf.text, pt.offset, true);
    if (backStep <= 0 || fwdStep <= 0) return;
    firstStart = pt.offset - backStep;
    splitOff = pt.offset;
    secondEnd = pt.offset + fwdStep;
  } else {
    const secondStep = ctx.codePointStep(leaf.text, pt.offset, false);
    const firstStep = ctx.codePointStep(
      leaf.text,
      pt.offset - secondStep,
      false
    );
    if (secondStep <= 0 || firstStep <= 0) return;
    secondEnd = pt.offset;
    splitOff = pt.offset - secondStep;
    firstStart = splitOff - firstStep;
  }
  const swapped =
    leaf.text.slice(splitOff, secondEnd) +
    leaf.text.slice(firstStart, splitOff);
  const nextCaret: Point = { offset: secondEnd, path: pt.path };
  ctx.runTx(
    (tx) => {
      tx.deleteText(pt.path, firstStart, secondEnd - firstStart, ctx.root);
      tx.insertText(pt.path, firstStart, swapped, ctx.root);
      ctx.commitCollapsedSelection(tx, nextCaret);
    },
    'input:insertTranspose',
    false
  );
}

function handleMacOpenLine(
  ctx: InputKeydownAdvancedContext,
  event: KeyboardEvent
): boolean {
  const sel = ctx.getActiveSelection();
  if (!sel || ctx.isPointOrSelectionReadOnly(sel)) return false;
  // native-override: macOS Ctrl+O open-line inserts newline after caret while keeping selection on original line
  event.preventDefault();
  const isCollapsed =
    pathEquals(sel.anchor.path, sel.focus.path) &&
    sel.anchor.offset === sel.focus.offset;
  if (isCollapsed) {
    const voidBlockPath = ctx.findEnclosingVoidPath(sel.anchor.path);
    if (
      voidBlockPath &&
      voidBlockPath.length === 1 &&
      !ctx.isInlineTypeName(
        (ctx.readNode(voidBlockPath) as ElementNode | null)?.type ?? '',
        ctx.isSchemaInline
      )
    ) {
      ctx.insertParagraphAfterVoid(voidBlockPath, 'input:openLine');
      ctx.scheduleCaretReveal();
      ctx.syncSelectionToDOM();
      return true;
    }
    const blockPath = ctx.resolveBlockPathForPoint(sel.anchor);
    const blockNode = ctx.readNode(blockPath);
    if (
      blockNode &&
      isElementNode(blockNode) &&
      ctx.isTableCellNode(blockNode) &&
      ctx.isTextOnlyCellNode(blockNode)
    ) {
      return true;
    }
    const parentPath = blockPath.slice(0, -1);
    const insertIdx = blockPath.at(-1) ?? 0;
    const defaultType = ctx.getDefaultParagraphType();
    ctx.runTx((tx) => {
      tx.insertNodes(
        parentPath,
        insertIdx,
        [{ children: [{ text: '' }], type: defaultType }],
        ctx.root
      );
      ctx.commitCollapsedSelection(tx, { offset: 0, path: [...blockPath, 0] });
    }, 'input:openLine');
  } else {
    ctx.runTx((tx) => {
      const pt = ctx.deleteSelectionInTx(tx, sel, 'replace');
      tx.splitNode(pt.path, pt.offset, undefined, ctx.root);
      const nextBlockPath = ctx.nextSiblingPath(
        ctx.resolveBlockPathForPoint(pt)
      );
      const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, ctx.root);
      if (
        nextBlock &&
        isElementNode(nextBlock) &&
        nextBlock.children.length === 0
      ) {
        tx.insertNodes(nextBlockPath, 0, [{ text: '' }], ctx.root);
      }
      ctx.commitCollapsedSelection(tx, {
        offset: 0,
        path: [...nextBlockPath, 0],
      });
    }, 'input:openLine');
  }
  ctx.scheduleCaretReveal();
  ctx.syncSelectionToDOM();
  return true;
}

function handleBidiHomeEnd(
  ctx: InputKeydownAdvancedContext,
  event: KeyboardEvent,
  isEnd: boolean,
  effectiveFocus: Point | null,
  focusBlockNode: Descendant | null,
  activeSel: { readonly anchor: Point; readonly focus: Point } | null
): boolean {
  const domSel = ctx.getDomSel();
  if (
    !domSel ||
    !domSel.focusNode ||
    !ctx.inEditable(domSel.focusNode) ||
    ctx.isForeign(domSel.focusNode)
  ) {
    return false;
  }
  const collectBlockPlainText = (n: Descendant): string =>
    isTextNode(n) ? n.text : n.children.map(collectBlockPlainText).join('');
  const focusBlockEl =
    domSel.focusNode instanceof Element
      ? domSel.focusNode
      : (domSel.focusNode.parentElement ?? ctx.editable);
  const computedDir =
    ctx.doc.defaultView?.getComputedStyle?.(focusBlockEl)?.direction ?? 'ltr';
  const hasBidi =
    computedDir === 'rtl' ||
    (focusBlockNode !== null &&
      BIDI_RTL_RE.test(collectBlockPlainText(focusBlockNode)));
  if (!hasBidi) return false;
  const beforeNode = domSel.focusNode;
  const beforeOffset = domSel.focusOffset;
  const beforeMember = ctx.isSetRoot() ? effectiveFocus?.path[0] : undefined;
  try {
    if (
      modifyDOMSelection(
        domSel,
        event.shiftKey ? 'extend' : 'move',
        isEnd ? 'forward' : 'backward',
        'lineboundary'
      ) &&
      domSel.anchorNode &&
      domSel.focusNode &&
      ctx.inEditable(domSel.anchorNode) &&
      ctx.inEditable(domSel.focusNode) &&
      !ctx.isForeign(domSel.anchorNode) &&
      !ctx.isForeign(domSel.focusNode)
    ) {
      const nextAnchor = ctx.fromDOMPoint(
        ctx.editable,
        ctx.getBlock,
        domSel.anchorNode,
        domSel.anchorOffset,
        ctx.getSelectionHintIdx()
      );
      const nextFocus = ctx.fromDOMPoint(
        ctx.editable,
        ctx.getBlock,
        domSel.focusNode,
        domSel.focusOffset,
        nextAnchor?.path[0] ?? ctx.getSelectionHintIdx()
      );
      if (
        nextAnchor &&
        nextFocus &&
        (beforeMember === undefined || nextFocus.path[0] === beforeMember)
      ) {
        // native-override: keep line-edge selection clamped inside current member instead of crossing native boundaries
        event.preventDefault();
        if (
          domSel.focusNode !== beforeNode ||
          domSel.focusOffset !== beforeOffset ||
          !activeSel ||
          ctx.comparePoints(activeSel.anchor, nextAnchor) !== 0 ||
          ctx.comparePoints(activeSel.focus, nextFocus) !== 0
        ) {
          ctx.editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: ctx.withRoot(nextAnchor),
                focus: ctx.withRoot(nextFocus),
                kind: 'text',
                ...(ctx.root && ctx.root !== 'main' ? { root: ctx.root } : {}),
              });
            },
            { origin: 'dom:selection', save: false }
          );
        }
        return true;
      }
    }
  } catch {
    // Fall through to model-level line/block edge resolution
  }
  return false;
}

function handleRichShiftArrowKeyDown(
  ctx: InputKeydownAdvancedContext,
  event: KeyboardEvent,
  sel: { readonly anchor: Point; readonly focus: Point }
): { readonly handled: boolean; readonly nextFocus: Point | null } {
  const {
    comparePoints,
    doc,
    editor,
    findEnclosingVoidPath,
    findFirstLeafPath,
    findLastLeafPoint,
    getBlock,
    isInlineTypeName,
    isPathInsideHiddenSkipBoundary,
    isSchemaInline,
    isSetRoot,
    isVoidBlock,
    readNode,
    resolveBlockPathForPoint,
    root,
    slotView,
  } = ctx;
  const isVertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
  const isForward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
  const { focus } = sel;
  const leaf = readNode(focus.path);
  const parentPath = focus.path.slice(0, -1);
  const leafIdx = focus.path.at(-1) ?? 0;
  const parentNode = readNode(parentPath);
  let nextFocus: Point | null = null;
  const focusVoidPath = findEnclosingVoidPath(focus.path);
  if (focusVoidPath && focusVoidPath.length === 1 && !isSetRoot()) {
    const adjBlockIdx = focusVoidPath[0] + (isForward ? 1 : -1);
    const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
    if (adjBlock) {
      nextFocus = isForward
        ? {
            offset: 0,
            path: isElementNode(adjBlock)
              ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
              : [adjBlockIdx],
          }
        : findLastLeafPoint(adjBlock, [adjBlockIdx]);
    }
  } else if (focusVoidPath && focusVoidPath.length > 1) {
    if (!isVertical) {
      const voidParentPath = focusVoidPath.slice(0, -1);
      const voidIdx = focusVoidPath.at(-1) ?? 0;
      const voidParentNode = readNode(voidParentPath);
      if (voidParentNode && isElementNode(voidParentNode)) {
        const adjIdx = voidIdx + (isForward ? 1 : -1);
        if (adjIdx >= 0 && adjIdx < voidParentNode.children.length) {
          const adjChild = voidParentNode.children[adjIdx];
          if (isTextNode(adjChild)) {
            nextFocus = {
              offset: isForward ? 0 : adjChild.text.length,
              path: [...voidParentPath, adjIdx],
            };
          } else if (isElementNode(adjChild)) {
            nextFocus =
              !isForward && !isVoidBlock(adjChild)
                ? findLastLeafPoint(adjChild, [...voidParentPath, adjIdx])
                : {
                    offset: 0,
                    path: findFirstLeafPath(adjChild.children, [
                      ...voidParentPath,
                      adjIdx,
                    ]),
                  };
          }
        } else if (voidParentPath.length === 1 && !isSetRoot()) {
          const adjBlockIdx = voidParentPath[0] + (isForward ? 1 : -1);
          const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
          if (adjBlock) {
            nextFocus = isForward
              ? {
                  offset: 0,
                  path: isElementNode(adjBlock)
                    ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                    : [adjBlockIdx],
                }
              : findLastLeafPoint(adjBlock, [adjBlockIdx]);
          }
        }
      }
    } else if (!isSetRoot()) {
      const adjBlockIdx = focusVoidPath[0] + (isForward ? 1 : -1);
      const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
      if (adjBlock) {
        nextFocus = isForward
          ? {
              offset: 0,
              path: isElementNode(adjBlock)
                ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                : [adjBlockIdx],
            }
          : findLastLeafPoint(adjBlock, [adjBlockIdx]);
      }
    }
  } else if (
    !isVertical &&
    leaf &&
    isTextNode(leaf) &&
    parentNode &&
    isElementNode(parentNode)
  ) {
    const atEdge = isForward
      ? focus.offset >= leaf.text.length
      : focus.offset <= 0;
    if (atEdge) {
      const adjIdx = leafIdx + (isForward ? 1 : -1);
      const adjSib = parentNode.children[adjIdx];
      if (adjSib && isElementNode(adjSib) && isVoidBlock(adjSib)) {
        nextFocus = {
          offset: 0,
          path: findFirstLeafPath(adjSib.children, [...parentPath, adjIdx]),
        };
      } else if (
        !isSetRoot() &&
        ((isForward && leafIdx === parentNode.children.length - 1) ||
          (!isForward && leafIdx === 0))
      ) {
        const blockIdx = focus.path[0] ?? 0;
        const adjBlockIdx = blockIdx + (isForward ? 1 : -1);
        const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
        if (
          adjBlock &&
          isElementNode(adjBlock) &&
          isVoidBlock(adjBlock) &&
          !isInlineTypeName(adjBlock.type, isSchemaInline)
        ) {
          nextFocus = {
            offset: 0,
            path: findFirstLeafPath(adjBlock.children, [adjBlockIdx]),
          };
        }
      }
    }
  } else if (isVertical && !isSetRoot()) {
    const blockIdx = focus.path[0] ?? 0;
    const curBlock = getBlock(blockIdx);
    const adjBlockIdx = blockIdx + (isForward ? 1 : -1);
    const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
    if (
      curBlock &&
      isElementNode(curBlock) &&
      adjBlock &&
      isElementNode(adjBlock) &&
      isVoidBlock(adjBlock) &&
      !isInlineTypeName(adjBlock.type, isSchemaInline)
    ) {
      const edgePt: Point = isForward
        ? findLastLeafPoint(curBlock, [blockIdx])
        : {
            offset: 0,
            path: findFirstLeafPath(curBlock.children, [blockIdx]),
          };
      let shouldEnterVoid = comparePoints(focus, edgePt) === 0;
      if (!shouldEnterVoid) {
        const focusDom = toDOMPoint(slotView, focus, null, getBlock);
        const edgeDom = toDOMPoint(slotView, edgePt, null, getBlock);
        if (!focusDom || !edgeDom) {
          shouldEnterVoid = true;
        } else {
          const focusRange = doc.createRange();
          focusRange.setStart(focusDom[0], focusDom[1]);
          focusRange.collapse(true);
          const focusRect =
            focusRange.getClientRects()[0] ??
            focusRange.getBoundingClientRect();
          const edgeRange = doc.createRange();
          edgeRange.setStart(edgeDom[0], edgeDom[1]);
          edgeRange.collapse(true);
          const edgeRect =
            edgeRange.getClientRects()[0] ?? edgeRange.getBoundingClientRect();
          if (
            !focusRect ||
            !edgeRect ||
            (focusRect.height === 0 && focusRect.width === 0) ||
            (edgeRect.height === 0 && edgeRect.width === 0)
          ) {
            shouldEnterVoid = true;
          } else {
            const tol = Math.max(4, (focusRect.height || 16) * 0.6);
            shouldEnterVoid = isForward
              ? Math.abs(focusRect.bottom - edgeRect.bottom) <= tol
              : Math.abs(focusRect.top - edgeRect.top) <= tol;
          }
        }
      }
      if (shouldEnterVoid) {
        nextFocus = {
          offset: 0,
          path: findFirstLeafPath(adjBlock.children, [adjBlockIdx]),
        };
      }
    }
  }
  if (!nextFocus && !isSetRoot()) {
    const rootChildren = editor.read.children(root);
    const readChildrenAt = (parentP: Path): readonly Descendant[] | null => {
      let list: readonly Descendant[] = rootChildren;
      for (const idx of parentP) {
        const child = list[idx];
        if (!child || !isElementNode(child)) return null;
        list = child.children;
      }
      return list;
    };
    const descendLeaf = (
      startNode: Descendant,
      startPath: Path,
      forward: boolean
    ): { readonly length: number; readonly path: Path } | null => {
      let cur: Descendant = startNode;
      const p = [...startPath];
      while (isElementNode(cur)) {
        if (cur.children.length === 0) return null;
        const idx = forward ? 0 : cur.children.length - 1;
        p.push(idx);
        cur = cur.children[idx];
      }
      return isTextNode(cur) ? { length: cur.text.length, path: p } : null;
    };
    const stepLeaf = (
      fromPath: Path,
      stepDir: 1 | -1
    ): { readonly length: number; readonly path: Path } | null => {
      for (let d = fromPath.length - 1; d >= 0; d -= 1) {
        const parentP = fromPath.slice(0, d);
        const siblings = readChildrenAt(parentP);
        if (!siblings) continue;
        for (
          let idx = fromPath[d] + stepDir;
          idx >= 0 && idx < siblings.length;
          idx += stepDir
        ) {
          const hit = descendLeaf(
            siblings[idx],
            [...parentP, idx],
            stepDir > 0
          );
          if (hit) return hit;
        }
      }
      return null;
    };
    if (leaf && isTextNode(leaf)) {
      const atHorizEdge =
        !isVertical &&
        (isForward ? focus.offset >= leaf.text.length : focus.offset <= 0);
      if (atHorizEdge || isVertical) {
        const stepDir: 1 | -1 = isForward ? 1 : -1;
        let cand = stepLeaf(focus.path, stepDir);
        if (isVertical) {
          const curBlockPath = resolveBlockPathForPoint(focus);
          while (
            cand &&
            pathEquals(
              resolveBlockPathForPoint({ offset: 0, path: cand.path }),
              curBlockPath
            )
          ) {
            cand = stepLeaf(cand.path, stepDir);
          }
        }
        if (cand && isPathInsideHiddenSkipBoundary(cand.path)) {
          while (cand && isPathInsideHiddenSkipBoundary(cand.path)) {
            cand = stepLeaf(cand.path, stepDir);
          }
          if (cand) {
            nextFocus = {
              offset: isVertical
                ? isForward
                  ? 0
                  : cand.length
                : isForward
                  ? Math.min(1, cand.length)
                  : Math.max(0, cand.length - 1),
              path: cand.path,
            };
          } else {
            // native-override: stop horizontal selection expansion cleanly at document boundary without native leak
            event.preventDefault();
            return { handled: true, nextFocus: null };
          }
        }
      }
    }
  }
  return { handled: false, nextFocus };
}

function handleRichArrowKeyDown(
  ctx: InputKeydownAdvancedContext,
  event: KeyboardEvent,
  stepCollapsedGrapheme: (
    pt: Point,
    isForward: boolean
  ) => { readonly handledBoundary: boolean; readonly nextPt: Point | null }
): boolean {
  const {
    commitCollapsedSelection,
    commitObjectNodeSelection,
    comparePoints,
    doc,
    editable,
    editor,
    findEnclosingVoidPath,
    findFirstLeafPath,
    findLastLeafPoint,
    getActiveSelection,
    getBlock,
    isInlineTypeName,
    isObjectBlock,
    isSchemaInline,
    isSetRoot,
    isVoidBlock,
    nextSiblingPath,
    readNode,
    resolveBlockPathForPoint,
    root,
    scheduleCaretReveal,
    slotView,
    syncSelectionToDOM,
  } = ctx;

  const isCollapsed = (sel: {
    readonly anchor: Point;
    readonly focus: Point;
  }) =>
    pathEquals(sel.anchor.path, sel.focus.path) &&
    sel.anchor.offset === sel.focus.offset;

  const findEnclosingObjectBlockPath = (path: Path): Path | null => {
    for (let len = 1; len <= path.length; len += 1) {
      const prefix = path.slice(0, len);
      if (isObjectBlock(readNode(prefix))) return prefix;
    }
    return null;
  };
  const getObjectBlockTextLength = (node: Descendant): number => {
    if (isTextNode(node)) return node.text.length;
    let total = 0;
    for (const ch of node.children) total += getObjectBlockTextLength(ch);
    return total;
  };
  const findElementDomForPath = (path: Path): HTMLElement | null => {
    if (path.length === 0) return null;
    const blockEl = slotView.getBlockElement(path[0]);
    if (!blockEl || path.length === 1) return blockEl;
    const node = readNode(path);
    const key = node ? editor.read.key(node, root) : null;
    if (key !== null) {
      const keyStr = String(key);
      const found = blockEl.querySelector<HTMLElement>(
        `[data-widget-key="${keyStr}"], [data-editor-node-key="${keyStr}"], [data-node-key="${keyStr}"]`
      );
      if (found) return found;
    }
    return blockEl;
  };
  const hasEnterableCaption = (
    blockPath: Path,
    blockNode: ElementNode
  ): boolean => {
    const blockEl = findElementDomForPath(blockPath);
    if (!blockEl) return getObjectBlockTextLength(blockNode) > 0;
    const captionEl =
      blockEl.querySelector<HTMLElement>('figcaption') ??
      blockEl.querySelector<HTMLElement>('[data-widget-content="true"]');
    if (!captionEl) return false;
    return isCaptionElementVisible(doc, editable, captionEl, blockEl);
  };
  const isBlockElementRtl = (el: HTMLElement | null): boolean => {
    if (!el) return false;
    const win = doc.defaultView;
    return typeof win?.getComputedStyle === 'function'
      ? win.getComputedStyle(el).direction === 'rtl'
      : false;
  };

  const rawNodeSel = editor.read.selection();
  if (rawNodeSel?.kind === 'node' && rawNodeSel.paths.length > 0) {
    const rawNodeRoot =
      'root' in rawNodeSel && typeof rawNodeSel.root === 'string'
        ? rawNodeSel.root === 'main'
          ? undefined
          : rawNodeSel.root
        : undefined;
    if (rawNodeRoot === root) {
      const objPath = rawNodeSel.paths[0];
      const objNode = readNode(objPath);
      if (objNode && isElementNode(objNode) && isObjectBlock(objNode)) {
        const isObjRtl = isBlockElementRtl(
          findElementDomForPath(objPath) ?? editable
        );
        const isBackward =
          event.key === 'ArrowUp' ||
          (isObjRtl ? event.key === 'ArrowRight' : event.key === 'ArrowLeft');
        if (!isBackward && hasEnterableCaption(objPath, objNode)) {
          const capStart: Point = {
            offset: 0,
            path: findFirstLeafPath(objNode.children, objPath),
          };
          // native-override: forward arrow from selected object enters editable caption instead of skipping node
          event.preventDefault();
          editor.tx(
            (tx) => {
              commitCollapsedSelection(tx, capStart);
            },
            { origin: 'input:arrowIntoCaption', save: false }
          );
          syncSelectionToDOM();
          return true;
        }
        const parentPath = objPath.slice(0, -1);
        const curIdx = objPath.at(-1) ?? 0;
        const adjIdx = curIdx + (isBackward ? -1 : 1);
        const adjPath: Path = [...parentPath, adjIdx];
        const adjNode = adjIdx >= 0 ? readNode(adjPath) : null;
        if (adjNode) {
          // native-override: arrow key from selected object moves selection to adjacent sibling block in model
          event.preventDefault();
          editor.tx(
            (tx) => {
              if (adjNode && isElementNode(adjNode) && isObjectBlock(adjNode)) {
                if (isBackward && hasEnterableCaption(adjPath, adjNode)) {
                  commitCollapsedSelection(
                    tx,
                    findLastLeafPoint(adjNode, adjPath)
                  );
                } else {
                  commitObjectNodeSelection(tx, adjPath);
                }
              } else if (isBackward) {
                commitCollapsedSelection(
                  tx,
                  findLastLeafPoint(adjNode, adjPath)
                );
              } else {
                commitCollapsedSelection(tx, {
                  offset: 0,
                  path: isElementNode(adjNode)
                    ? findFirstLeafPath(adjNode.children, adjPath)
                    : adjPath,
                });
              }
            },
            { origin: 'input:arrowOutOfObject', save: false }
          );
          syncSelectionToDOM();
          return true;
        }
        // native-override: keep object node selected at root edge when no adjacent sibling exists
        event.preventDefault();
        return true;
      }
    }
  }

  const sel = getActiveSelection();
  if (sel) {
    if (
      isCollapsed(sel) &&
      (event.key === 'ArrowRight' || event.key === 'ArrowDown') &&
      editable.hasAttribute('data-editor-owner-root')
    ) {
      const rootChildren = editor.read.children(root);
      const lastIdx = rootChildren.length - 1;
      const lastPt =
        lastIdx >= 0
          ? findLastLeafPoint(rootChildren[lastIdx], [lastIdx])
          : null;
      let atTrailingEnd = Boolean(
        lastPt && comparePoints(sel.anchor, lastPt) >= 0
      );
      if (
        !atTrailingEnd &&
        event.key === 'ArrowDown' &&
        lastPt &&
        sel.anchor.path[0] === lastIdx
      ) {
        const leaf = readNode(sel.anchor.path);
        if (
          !leaf ||
          !isTextNode(leaf) ||
          !leaf.text.slice(sel.anchor.offset).includes('\n')
        ) {
          atTrailingEnd = true;
        }
      }
      if (atTrailingEnd) {
        const ownerEditable =
          editable.parentElement?.closest<HTMLElement>(
            '[data-editor="true"]'
          ) ?? null;
        let hasFollowingEditable = false;
        if (ownerEditable) {
          let topChild: HTMLElement | null = editable;
          while (
            topChild &&
            topChild.parentElement &&
            topChild.parentElement !== ownerEditable
          ) {
            topChild = topChild.parentElement;
          }
          if (topChild && topChild.parentElement === ownerEditable) {
            for (
              let sib = topChild.nextElementSibling as HTMLElement | null;
              sib;
              sib = sib.nextElementSibling as HTMLElement | null
            ) {
              if (
                sib.hasAttribute('data-editor-spacer') ||
                sib.hasAttribute('data-virtual-spacer') ||
                sib.hasAttribute('data-editor-root-chrome-ignore') ||
                sib.hasAttribute('data-editor-drop-cursor') ||
                sib.hasAttribute('data-editor-view-selection')
              ) {
                continue;
              }
              hasFollowingEditable = true;
              break;
            }
          }
        }
        if (!hasFollowingEditable) {
          // native-override: block native arrow escape when no editable sibling follows current position
          event.preventDefault();
          return true;
        }
      }
    }
    const isBackward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (!isCollapsed(sel)) {
      if (
        findEnclosingVoidPath(sel.anchor.path) ||
        findEnclosingVoidPath(sel.focus.path)
      ) {
        const cmp = comparePoints(sel.anchor, sel.focus);
        const targetPt = isBackward
          ? cmp <= 0
            ? sel.anchor
            : sel.focus
          : cmp >= 0
            ? sel.anchor
            : sel.focus;
        // native-override: collapse expanded selection to directional edge in model instead of browser collapse
        event.preventDefault();
        editor.tx(
          (tx) => {
            commitCollapsedSelection(tx, targetPt);
          },
          { origin: 'input:arrowVoidCollapse', save: false }
        );
        syncSelectionToDOM();
        return true;
      }
    } else {
      const voidPath = findEnclosingVoidPath(sel.anchor.path);
      const isHorizontalArrow =
        event.key === 'ArrowLeft' || event.key === 'ArrowRight';
      if (voidPath && voidPath.length === 1) {
        const blockIdx = voidPath[0];
        const adjBlockIdx = blockIdx + (isBackward ? -1 : 1);
        const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
        if (adjBlock) {
          const targetPt: Point = isBackward
            ? findLastLeafPoint(adjBlock, [adjBlockIdx])
            : {
                offset: 0,
                path: isElementNode(adjBlock)
                  ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                  : [adjBlockIdx],
              };
          // native-override: step caret across void block boundary into adjacent block in model
          event.preventDefault();
          editor.tx(
            (tx) => {
              commitCollapsedSelection(tx, targetPt);
            },
            { origin: 'input:arrowOutOfVoid', save: false }
          );
          syncSelectionToDOM();
          return true;
        }
      } else if (voidPath && voidPath.length > 1 && isHorizontalArrow) {
        const parentPath = voidPath.slice(0, -1);
        const voidIdx = voidPath.at(-1) ?? 0;
        const parentNode = readNode(parentPath);
        let targetPt: Point | null = null;
        if (parentNode && isElementNode(parentNode)) {
          const adjIdx = voidIdx + (isBackward ? -1 : 1);
          if (adjIdx >= 0 && adjIdx < parentNode.children.length) {
            const adjChild = parentNode.children[adjIdx];
            if (isTextNode(adjChild)) {
              targetPt = {
                offset: isBackward ? adjChild.text.length : 0,
                path: [...parentPath, adjIdx],
              };
            } else if (isElementNode(adjChild)) {
              targetPt =
                isBackward && !isVoidBlock(adjChild)
                  ? findLastLeafPoint(adjChild, [...parentPath, adjIdx])
                  : {
                      offset: 0,
                      path: findFirstLeafPath(adjChild.children, [
                        ...parentPath,
                        adjIdx,
                      ]),
                    };
            }
          } else if (parentPath.length === 1) {
            const adjBlockIdx = parentPath[0] + (isBackward ? -1 : 1);
            const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
            if (adjBlock) {
              targetPt = isBackward
                ? findLastLeafPoint(adjBlock, [adjBlockIdx])
                : {
                    offset: 0,
                    path: isElementNode(adjBlock)
                      ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                      : [adjBlockIdx],
                  };
            }
          }
        }
        if (targetPt) {
          const resolvedTarget = targetPt;
          // native-override: move caret past inline void or block boundary to computed target point in model
          event.preventDefault();
          editor.tx(
            (tx) => {
              commitCollapsedSelection(tx, resolvedTarget);
            },
            { origin: 'input:arrowOutOfVoid', save: false }
          );
          syncSelectionToDOM();
          return true;
        }
      } else if (!voidPath) {
        if (isHorizontalArrow && sel.anchor.path.length >= 2) {
          const leaf = readNode(sel.anchor.path);
          const parentPath = sel.anchor.path.slice(0, -1);
          const leafIdx = sel.anchor.path.at(-1) ?? 0;
          const parentNode = readNode(parentPath);
          if (
            leaf &&
            isTextNode(leaf) &&
            parentNode &&
            isElementNode(parentNode) &&
            (isBackward
              ? sel.anchor.offset <= 0
              : sel.anchor.offset >= leaf.text.length)
          ) {
            const adjIdx = leafIdx + (isBackward ? -1 : 1);
            const adjChild =
              adjIdx >= 0 && adjIdx < parentNode.children.length
                ? parentNode.children[adjIdx]
                : null;
            if (
              adjChild &&
              isElementNode(adjChild) &&
              isVoidBlock(adjChild) &&
              isInlineTypeName(adjChild.type, isSchemaInline)
            ) {
              const targetPt: Point = {
                offset: 0,
                path: findFirstLeafPath(adjChild.children, [
                  ...parentPath,
                  adjIdx,
                ]),
              };
              // native-override: step into adjacent inline element leaf in model without trapping browser caret
              event.preventDefault();
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, targetPt);
                },
                { origin: 'input:arrowIntoVoid', save: false }
              );
              syncSelectionToDOM();
              return true;
            }
          }
        }
        if (!isSetRoot()) {
          const isAtBlockVisualEdge = (
            blockNodeForEdge: ElementNode,
            blockPathForEdge: Path,
            edgeBackward: boolean
          ): boolean => {
            const edgePt: Point = edgeBackward
              ? {
                  offset: 0,
                  path: findFirstLeafPath(
                    blockNodeForEdge.children,
                    blockPathForEdge
                  ),
                }
              : findLastLeafPoint(blockNodeForEdge, blockPathForEdge);
            if (isHorizontalArrow || comparePoints(sel.anchor, edgePt) === 0) {
              return comparePoints(sel.anchor, edgePt) === 0;
            }
            const caretRect = getCaretViewportRect(editable);
            const edgeDom = toDOMPoint(slotView, edgePt, null, getBlock);
            if (!caretRect || !edgeDom) return true;
            const edgeRange = doc.createRange();
            edgeRange.setStart(edgeDom[0], edgeDom[1]);
            edgeRange.collapse(true);
            const edgeRect =
              edgeRange.getClientRects()[0] ??
              edgeRange.getBoundingClientRect();
            if (!edgeRect || (edgeRect.height === 0 && edgeRect.width === 0)) {
              return true;
            }
            const tol = Math.max(4, (caretRect.height || 16) * 0.6);
            return edgeBackward
              ? Math.abs(caretRect.top - edgeRect.top) <= tol
              : Math.abs(caretRect.bottom - edgeRect.bottom) <= tol;
          };

          const enclosingObjPath = findEnclosingObjectBlockPath(
            sel.anchor.path
          );
          if (enclosingObjPath) {
            const enclosingObj = readNode(enclosingObjPath);
            const enclosingBlockEl = findElementDomForPath(enclosingObjPath);
            const captionBackward = isHorizontalArrow
              ? isBlockElementRtl(enclosingBlockEl)
                ? event.key === 'ArrowRight'
                : event.key === 'ArrowLeft'
              : isBackward;
            if (
              enclosingObj &&
              isElementNode(enclosingObj) &&
              isObjectBlock(enclosingObj) &&
              isAtBlockVisualEdge(
                enclosingObj,
                enclosingObjPath,
                captionBackward
              )
            ) {
              if (captionBackward) {
                // native-override: backward arrow at caption start selects enclosing object node in model
                event.preventDefault();
                editor.tx(
                  (tx) => {
                    commitObjectNodeSelection(tx, enclosingObjPath);
                  },
                  { origin: 'input:arrowOutOfCaption', save: false }
                );
                syncSelectionToDOM();
                return true;
              }
              const nextAdjPath = nextSiblingPath(enclosingObjPath);
              const nextAdjNode = readNode(nextAdjPath);
              if (nextAdjNode) {
                // native-override: forward arrow at caption end exits object block to next sibling in model
                event.preventDefault();
                editor.tx(
                  (tx) => {
                    if (isObjectBlock(nextAdjNode)) {
                      commitObjectNodeSelection(tx, nextAdjPath);
                    } else {
                      commitCollapsedSelection(tx, {
                        offset: 0,
                        path: isElementNode(nextAdjNode)
                          ? findFirstLeafPath(nextAdjNode.children, nextAdjPath)
                          : nextAdjPath,
                      });
                    }
                  },
                  { origin: 'input:arrowOutOfCaption', save: false }
                );
                syncSelectionToDOM();
                return true;
              }
            }
          }

          const curBlockPath = resolveBlockPathForPoint(sel.anchor);
          const curParentPath = curBlockPath.slice(0, -1);
          const curSibIdx = curBlockPath.at(-1) ?? 0;
          const curBlock = readNode(curBlockPath);
          const curBlockEl = findElementDomForPath(curBlockPath);
          const blockMoveBackward = isHorizontalArrow
            ? isBlockElementRtl(curBlockEl)
              ? event.key === 'ArrowRight'
              : event.key === 'ArrowLeft'
            : isBackward;
          const adjSibIdx = curSibIdx + (blockMoveBackward ? -1 : 1);
          const adjBlockPath: Path = [...curParentPath, adjSibIdx];
          const adjBlock = adjSibIdx >= 0 ? readNode(adjBlockPath) : null;
          if (
            curBlock &&
            isElementNode(curBlock) &&
            adjBlock &&
            isElementNode(adjBlock) &&
            (isObjectBlock(adjBlock) ||
              (isVoidBlock(adjBlock) &&
                !isInlineTypeName(adjBlock.type, isSchemaInline))) &&
            isAtBlockVisualEdge(curBlock, curBlockPath, blockMoveBackward)
          ) {
            // native-override: select adjacent object or void block in model when crossing visual block edge
            event.preventDefault();
            if (isObjectBlock(adjBlock)) {
              editor.tx(
                (tx) => {
                  if (
                    blockMoveBackward &&
                    hasEnterableCaption(adjBlockPath, adjBlock)
                  ) {
                    commitCollapsedSelection(
                      tx,
                      findLastLeafPoint(adjBlock, adjBlockPath)
                    );
                  } else {
                    commitObjectNodeSelection(tx, adjBlockPath);
                  }
                },
                { origin: 'input:arrowIntoObject', save: false }
              );
            } else {
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, {
                    offset: 0,
                    path: findFirstLeafPath(adjBlock.children, adjBlockPath),
                  });
                },
                { origin: 'input:arrowIntoVoid', save: false }
              );
            }
            syncSelectionToDOM();
            return true;
          }
        }
      }
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const blockElForWm =
        slotView.getBlockElement(sel.focus.path[0] ?? 0) ?? editable;
      const cs = doc.defaultView?.getComputedStyle?.(blockElForWm);
      const wm = cs?.writingMode ?? '';
      if (wm.startsWith('vertical-') || wm.startsWith('sideways-')) {
        const inlineReversed =
          (wm === 'sideways-lr') !== (cs?.direction === 'rtl');
        const isForward = (event.key === 'ArrowDown') !== inlineReversed;
        let nextPt: Point | null = null;
        let handledBoundary = false;
        if (!isCollapsed(sel)) {
          nextPt =
            comparePoints(sel.anchor, sel.focus) <= 0
              ? isForward
                ? sel.focus
                : sel.anchor
              : isForward
                ? sel.anchor
                : sel.focus;
        } else {
          ({ handledBoundary, nextPt } = stepCollapsedGrapheme(
            sel.anchor,
            isForward
          ));
        }
        if (nextPt || handledBoundary) {
          // native-override: step across grapheme cluster or inline boundary in model so caret never splits emoji or escapes
          event.preventDefault();
          if (nextPt) {
            const resolvedNext = nextPt;
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, resolvedNext);
              },
              { origin: 'dom:selection', save: false }
            );
            syncSelectionToDOM(undefined, true);
            scheduleCaretReveal();
          }
          return true;
        }
      }
    }
  }
  return false;
}

function runDeferredAndroidCtrlDelete(
  ctx: InputKeydownAdvancedContext,
  deferredType: string
): void {
  if (ctx.isReadOnly()) return;
  const curSel = ctx.getActiveSelection();
  const curIsRange =
    curSel !== null &&
    !(
      pathEquals(curSel.anchor.path, curSel.focus.path) &&
      curSel.anchor.offset === curSel.focus.offset
    );
  if (deferredType === 'deleteContentBackward') {
    ctx.handleCharDelete(false, curSel, curIsRange);
  } else {
    const pt = ctx.getActiveTextPoint();
    if (pt) {
      const leaf = ctx.readNode(pt.path);
      if (leaf && isTextNode(leaf) && pt.offset > 0) {
        const startOff = findWordBackwardStartRich(leaf.text, pt.offset);
        const delLen = pt.offset - startOff;
        if (delLen > 0) {
          ctx.deleteTextTx(
            pt.path,
            startOff,
            delLen,
            { offset: startOff, path: pt.path },
            'input:deleteWordBackward',
            true
          );
        }
      }
    }
  }
}

function handleRichAndroidKeyUp(
  ctx: InputKeydownAdvancedContext,
  rawEvent: Event
): void {
  const event = rawEvent as KeyboardEvent;
  const lowerKey = event.key.toLowerCase();
  if (lowerKey === 'z' || event.code === 'KeyZ') {
    ctx.clearAndroidCtrlState();
    if (!ctx.isReadOnly()) {
      const hist = ctx.editor.getPort(HistoryReplayPort);
      if (hist) {
        if (event.shiftKey) hist.redo();
        else hist.undo();
        ctx.syncSelectionToDOM();
      }
    }
    return;
  }
  if (lowerKey === 'y' || event.code === 'KeyY') {
    ctx.clearAndroidCtrlState();
    if (!ctx.isReadOnly()) {
      const hist = ctx.editor.getPort(HistoryReplayPort);
      if (hist) {
        hist.redo();
        ctx.syncSelectionToDOM();
      }
    }
    return;
  }
  if (event.key === 'Backspace' || event.code === 'Backspace') {
    const deferred = ctx.getPendingAndroidCtrlDelete();
    ctx.clearAndroidCtrlState();
    if (deferred && !ctx.isReadOnly()) {
      runDeferredAndroidCtrlDelete(ctx, deferred.inputType);
    }
  }
}

function parseClipboardHtmlDoc(doc: Document, html: string): Document | null {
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

function serializeCopyPlainText(
  ctx: InputClipboardContext,
  nodes: readonly Descendant[],
  allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  activeRootName: string = ctx.root ?? 'main'
): string {
  const {
    editor,
    isInlineTypeName,
    isSchemaInline,
    isTableGridNode,
    isTableRowNode,
  } = ctx;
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

function extractCoverageFilteredCopySlice(
  ctx: InputClipboardContext,
  rootChildren: readonly Descendant[],
  from: Point,
  to: Point,
  collectReferencedRoots: (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => Record<string, readonly Descendant[]> | undefined
) {
  const {
    editor,
    findFirstLeafPath,
    findLastLeafPoint,
    slotView,
    stripReviewMarks,
  } = ctx;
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

function extractSingleUrlMatchingHtml(
  doc: Document,
  html: string,
  text: string
): string | null {
  const trimmed = text.trim();
  if (!trimmed || !/^https?:\/\/\S+$/i.test(trimmed)) return null;
  if (!html || !/<[a-z!/]/i.test(html)) return trimmed;
  try {
    const parsed = parseClipboardHtmlDoc(doc, html);
    const body = parsed?.body;
    if (!body || body.textContent?.trim() !== trimmed) return null;
    if (body.children.length === 0) return trimmed;
    if (body.children.length === 1) {
      const only = body.children[0];
      if (only.tagName === 'A') return trimmed;
      if (
        only.tagName === 'P' ||
        only.tagName === 'DIV' ||
        only.tagName === 'SPAN'
      ) {
        if (only.children.length === 0) return trimmed;
        if (only.children.length === 1 && only.children[0].tagName === 'A') {
          return trimmed;
        }
      }
    }
  } catch {
    // Ignore DOMParser errors.
  }
  return null;
}

function tryPasteSingleUrl(
  ctx: InputClipboardContext,
  event: ClipboardEvent,
  html: string,
  text: string,
  alreadyPrevented: boolean,
  activeSelForPaste: TextSelection | null,
  targetPtForPaste: Point | null
): boolean {
  const singleUrlFromHtml = extractSingleUrlMatchingHtml(ctx.doc, html, text);
  if (!singleUrlFromHtml || !targetPtForPaste) return false;
  const leaf = ctx.readNode(targetPtForPaste.path);
  const ownBefore =
    leaf && isTextNode(leaf) ? leaf.text.slice(0, targetPtForPaste.offset) : '';
  const parentPath = targetPtForPaste.path.slice(0, -1);
  const leafIdx = targetPtForPaste.path.at(-1) ?? 0;
  const parentNode = ctx.readNode(parentPath);
  let prefix = '';
  if (parentNode && isElementNode(parentNode) && leafIdx > 0) {
    for (let i = 0; i < leafIdx; i += 1) {
      const sib = parentNode.children[i];
      if (isTextNode(sib)) prefix += sib.text;
    }
  }
  if (/\[[^\]\n]+\]\($/.test(prefix + ownBefore)) {
    // native-override: insert pasted URL into markdown link syntax through model transaction
    if (!alreadyPrevented) event.preventDefault();
    ctx.commitInsertText(
      singleUrlFromHtml,
      ctx.ORIGIN_PASTE,
      false,
      activeSelForPaste,
      targetPtForPaste
    );
    ctx.syncSelectionToDOM();
    ctx.maybeScrollForSoftKeyboard();
    return true;
  }
  if (ctx.runInputRules(targetPtForPaste, 'paste', singleUrlFromHtml)) {
    // native-override: paste input rule transformed pasted URL so suppress native browser paste
    if (!alreadyPrevented) event.preventDefault();
    ctx.maybeScrollForSoftKeyboard();
    return true;
  }
  return false;
}

function isPlainHtmlPayload(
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
    isInlineTypeName,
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

const TABLE_TYPES_RICH = new Set(['table']);
const TABLE_CELL_TYPES_RICH = new Set([
  'table-cell',
  'tableCell',
  'tableHeader',
  'tableHeaderCell',
  'td',
  'th',
]);

const deleteSelectedRangeRich: DomRichFeaturesModule['deleteSelectedRangeRich'] =
  (
    tx,
    sel,
    root,
    isCellPred,
    isGridPred,
    isInlinePred,
    isVoidPred,
    mode,
    isIsolatingPred,
    defaultParagraphType,
    isSkippedHiddenPath,
    rootPrefixLen,
    isSuggesting,
    helpers
  ) => {
    const {
      canJoinElements,
      comparePoints,
      findFirstLeafPath,
      findLastLeafPoint,
      isInlineTypeName,
      sameTextLeafMarks,
    } = helpers;
    let [from, to] =
      comparePoints(sel.anchor, sel.focus) <= 0
        ? [sel.anchor, sel.focus]
        : [sel.focus, sel.anchor];
    const getCurNode = (path: Path) => getNodeAtDoc(tx.getValue(), path, root);
    const isVoidBranch = (node: Descendant | null): boolean =>
      Boolean(node && isElementNode(node) && isVoidPred?.(node.type) === true);
    const isCell =
      isCellPred ?? ((el: ElementNode) => TABLE_CELL_TYPES_RICH.has(el.type));
    const isGrid =
      isGridPred ?? ((el: ElementNode) => TABLE_TYPES_RICH.has(el.type));
    const getRootNodes = () => {
      const val = tx.getValue();
      return root
        ? val.roots && Object.hasOwn(val.roots, root)
          ? val.roots[root]
          : []
        : val.children;
    };
    const removeSpanRespectingSkip = (
      parentPath: Path,
      startIdx: number,
      endExclusive: number
    ): number => {
      let skipped = 0;
      if (isSkippedHiddenPath) {
        for (let idx = endExclusive - 1; idx >= startIdx; idx -= 1) {
          if (isSkippedHiddenPath([...parentPath, idx])) skipped += 1;
          else tx.removeNodes(parentPath, idx, 1, root);
        }
      } else if (endExclusive > startIdx) {
        tx.removeNodes(parentPath, startIdx, endExclusive - startIdx, root);
      }
      return skipped;
    };
    const recurseSelf = (
      t: Transaction,
      s: TextSelection,
      r?: string,
      c?: (el: ElementNode) => boolean,
      g?: (el: ElementNode) => boolean,
      inl?: (t: string) => boolean,
      vd?: (t: string) => boolean,
      m: 'delete' | 'replace' = 'delete',
      iso?: (el: ElementNode) => boolean,
      defPara = 'paragraph',
      skip?: (path: Path) => boolean,
      prefLen = 0,
      sug = false
    ): Point =>
      deleteSelectedRangeRich(
        t,
        s,
        r,
        c,
        g,
        inl,
        vd,
        m,
        iso,
        defPara,
        skip,
        prefLen,
        sug,
        helpers
      );

    if (pathEquals(from.path, to.path)) {
      const len = to.offset - from.offset;
      const prevLeaf = getCurNode(from.path);
      const prevLen =
        prevLeaf && isTextNode(prevLeaf) ? prevLeaf.text.length : 0;
      if (len > 0) tx.deleteText(from.path, from.offset, len, root);
      if (mode === 'replace') return from;
      if (len > 0 && from.path.length >= 3) {
        const parentPath = from.path.slice(0, -1);
        const parentNode = getCurNode(parentPath);
        if (
          parentNode &&
          isElementNode(parentNode) &&
          isInlineTypeName(parentNode.type, isInlinePred)
        ) {
          const blockPath = parentPath.slice(0, -1);
          const inlineIdx = parentPath.at(-1) ?? 0;
          const leafIdx = from.path.at(-1) ?? 0;
          const atStartEdge = from.offset === 0 && leafIdx === 0;
          const atEndEdge =
            to.offset >= prevLen && leafIdx === parentNode.children.length - 1;
          if (atStartEdge && atEndEdge && parentNode.children.length === 1) {
            return { offset: 0, path: from.path };
          }
          if (atStartEdge && inlineIdx > 0) {
            const prevSib = getCurNode([...blockPath, inlineIdx - 1]);
            if (prevSib && isTextNode(prevSib)) {
              return {
                offset: prevSib.text.length,
                path: [...blockPath, inlineIdx - 1],
              };
            }
          } else if (atEndEdge) {
            const nextSib = getCurNode([...blockPath, inlineIdx + 1]);
            if (nextSib && isTextNode(nextSib)) {
              return { offset: 0, path: [...blockPath, inlineIdx + 1] };
            }
          }
        }
      }
      return from;
    }

    const tableMod = getDomTableModule();
    if (tableMod) {
      const tableResult = tableMod.deleteSelectedTableRange(
        tx,
        from,
        to,
        root,
        isCell,
        isGrid,
        isInlinePred,
        isVoidPred,
        mode,
        isIsolatingPred,
        defaultParagraphType,
        isSkippedHiddenPath,
        rootPrefixLen,
        isSuggesting,
        recurseSelf,
        findFirstLeafPath,
        findLastLeafPoint,
        comparePoints,
        isInlineTypeName
      );
      if (tableResult) return tableResult;
    }

    if (from.offset === 0 && to.offset === 0 && (to.path.at(-1) ?? 0) === 0) {
      const rootChildren = getRootNodes();
      const lastRootChild = rootChildren.at(-1);
      const docEndPt = lastRootChild
        ? findLastLeafPoint(lastRootChild, [rootChildren.length - 1])
        : null;
      const toIsDocEnd = docEndPt !== null && comparePoints(to, docEndPt) === 0;
      const hasVoidAncestor = (p: Path) => {
        for (let d = 1; d < p.length; d += 1) {
          if (isVoidBranch(getCurNode(p.slice(0, d)))) return true;
        }
        return false;
      };
      if (!hasVoidAncestor(from.path) && !hasVoidAncestor(to.path)) {
        if (
          isSuggesting &&
          mode === 'delete' &&
          !pathEquals(from.path.slice(0, -1), to.path.slice(0, -1))
        ) {
          tx.text.delete({
            at: {
              anchor: from,
              focus: to,
              ...(root !== undefined ? { root } : {}),
            },
            ...(root !== undefined ? { root } : {}),
          });
          const afterSel = tx.selection();
          if (afterSel?.kind === 'text') {
            return {
              offset: afterSel.anchor.offset,
              path: afterSel.anchor.path,
            };
          }
          return to;
        }
        if (!toIsDocEnd) {
          let curPath = to.path;
          let prevPt: Point | null = null;
          while (curPath.length > 0) {
            const idx = curPath.at(-1) ?? 0;
            const parentP = curPath.slice(0, -1);
            if (idx > 0) {
              const prevSibPath = [...parentP, idx - 1];
              const prevSib = getCurNode(prevSibPath);
              if (prevSib) {
                prevPt = findLastLeafPoint(prevSib, prevSibPath);
                break;
              }
            }
            curPath = parentP;
          }
          if (prevPt && comparePoints(prevPt, from) > 0) {
            to = prevPt;
            if (pathEquals(from.path, to.path)) {
              const len = to.offset - from.offset;
              if (len > 0) tx.deleteText(from.path, from.offset, len, root);
              return from;
            }
          }
        }
      }
    }

    let lcaDepth = 0;
    while (
      lcaDepth < from.path.length - 1 &&
      lcaDepth < to.path.length - 1 &&
      from.path[lcaDepth] === to.path[lcaDepth]
    ) {
      lcaDepth += 1;
    }
    const lcaPath = from.path.slice(0, lcaDepth);
    const fromBranchIdx = from.path[lcaDepth];
    const toBranchIdx = to.path[lcaDepth];
    const lcaNodeBefore = lcaPath.length > 0 ? getCurNode(lcaPath) : null;
    const hadMultiChildContainer = Boolean(
      mode === 'delete' &&
      lcaNodeBefore &&
      isElementNode(lcaNodeBefore) &&
      lcaNodeBefore.children.length > 1 &&
      !isGrid(lcaNodeBefore) &&
      !isCell(lcaNodeBefore) &&
      !isInlineTypeName(lcaNodeBefore.type, isInlinePred) &&
      !isVoidBranch(lcaNodeBefore) &&
      !isIsolatingPred?.(lcaNodeBefore)
    );
    const fromBranchNode =
      fromBranchIdx !== undefined
        ? getCurNode([...lcaPath, fromBranchIdx])
        : null;
    const toBranchNode =
      toBranchIdx !== undefined ? getCurNode([...lcaPath, toBranchIdx]) : null;
    const fromIsVoid = isVoidBranch(fromBranchNode);
    const toIsVoid = isVoidBranch(toBranchNode);

    if (
      mode === 'delete' &&
      fromIsVoid &&
      fromBranchIdx !== undefined &&
      toBranchIdx !== undefined &&
      toBranchIdx > fromBranchIdx &&
      from.offset === 0 &&
      to.offset === 0 &&
      !toIsVoid &&
      fromBranchNode &&
      isElementNode(fromBranchNode) &&
      !isInlineTypeName(fromBranchNode.type, isInlinePred) &&
      toBranchNode &&
      isElementNode(toBranchNode) &&
      !isInlineTypeName(toBranchNode.type, isInlinePred) &&
      pathEquals(
        from.path,
        findFirstLeafPath(fromBranchNode.children, [...lcaPath, fromBranchIdx])
      ) &&
      pathEquals(
        to.path,
        findFirstLeafPath(toBranchNode.children, [...lcaPath, toBranchIdx])
      )
    ) {
      const getLcaLen = (): number => {
        if (lcaPath.length === 0) return getRootNodes().length;
        const pNode = getCurNode(lcaPath);
        return pNode && isElementNode(pNode) ? pNode.children.length : 0;
      };
      const lenBefore = getLcaLen();
      removeSpanRespectingSkip(lcaPath, fromBranchIdx, toBranchIdx);
      const removedCount = Math.max(0, lenBefore - getLcaLen());
      const survivingToPath = [...lcaPath, toBranchIdx - removedCount];
      const survivingTo = getCurNode(survivingToPath);
      if (survivingTo && isElementNode(survivingTo)) {
        return {
          offset: 0,
          path: findFirstLeafPath(survivingTo.children, survivingToPath),
        };
      }
      return from;
    }

    if (!toIsVoid) {
      if (to.offset > 0) tx.deleteText(to.path, 0, to.offset, root);
      for (let d = to.path.length - 1; d > lcaDepth; d -= 1) {
        if (to.path[d] > 0) {
          removeSpanRespectingSkip(to.path.slice(0, d), 0, to.path[d]);
        }
      }
    }
    const skippedIntermediateCount =
      toBranchIdx > fromBranchIdx + 1
        ? removeSpanRespectingSkip(lcaPath, fromBranchIdx + 1, toBranchIdx)
        : 0;
    if (!fromIsVoid) {
      for (let d = from.path.length - 1; d > lcaDepth; d -= 1) {
        const parentPath = from.path.slice(0, d);
        const parentNode = getCurNode(parentPath);
        if (parentNode && isElementNode(parentNode)) {
          removeSpanRespectingSkip(
            parentPath,
            from.path[d] + 1,
            parentNode.children.length
          );
        }
      }
      const fromLeaf = getCurNode(from.path);
      if (
        fromLeaf &&
        isTextNode(fromLeaf) &&
        fromLeaf.text.length > from.offset
      ) {
        tx.deleteText(
          from.path,
          from.offset,
          fromLeaf.text.length - from.offset,
          root
        );
      }
    }

    if (skippedIntermediateCount > 0) return from;
    const nextToBranchIdx = fromBranchIdx + 1;
    if (toIsVoid || fromIsVoid) {
      if (toIsVoid) tx.removeNodes(lcaPath, nextToBranchIdx, 1, root);
      if (fromIsVoid) {
        tx.removeNodes(lcaPath, fromBranchIdx, 1, root);
        if (lcaPath.length === 0 && getRootNodes().length === 0) {
          tx.insertNodes(
            [],
            0,
            [{ children: [{ text: '' }], type: 'paragraph' }],
            root
          );
          return { offset: 0, path: [0, 0] };
        }
        const nextAtFrom = getCurNode([...lcaPath, fromBranchIdx]);
        if (nextAtFrom) {
          return {
            offset: 0,
            path: isElementNode(nextAtFrom)
              ? findFirstLeafPath(nextAtFrom.children, [
                  ...lcaPath,
                  fromBranchIdx,
                ])
              : [...lcaPath, fromBranchIdx],
          };
        }
        if (fromBranchIdx > 0) {
          const prevNode = getCurNode([...lcaPath, fromBranchIdx - 1]);
          if (prevNode) {
            return findLastLeafPoint(prevNode, [...lcaPath, fromBranchIdx - 1]);
          }
        }
      }
      return from;
    }

    const isEmptyBranch = (node: Descendant): boolean => {
      if (isTextNode(node)) return node.text.length === 0;
      if (isVoidPred?.(node.type) === true) return false;
      return node.children.length === 1 && isEmptyBranch(node.children[0]);
    };
    const mergeAdjacentLeaves = (
      parentP: Path,
      leftIdx: number,
      rightIdx: number,
      leftLeaf: TextNode,
      rightLeaf: TextNode
    ) => {
      const leftPath = [...parentP, leftIdx];
      if (sameTextLeafMarks(leftLeaf, rightLeaf)) {
        if (rightLeaf.text.length > 0) {
          tx.insertText(leftPath, leftLeaf.text.length, rightLeaf.text, root);
        }
        tx.removeNodes(parentP, rightIdx, 1, root);
      } else if (leftLeaf.text.length === 0 && rightLeaf.text.length > 0) {
        const pAfter = getCurNode(parentP);
        if (pAfter && isElementNode(pAfter) && pAfter.children.length > 1) {
          tx.removeNodes(parentP, leftIdx, 1, root);
          if (pathEquals(from.path, leftPath)) {
            from = { offset: 0, path: leftPath };
          }
        }
      } else if (rightLeaf.text.length === 0) {
        const pAfter = getCurNode(parentP);
        if (pAfter && isElementNode(pAfter) && pAfter.children.length > 1) {
          tx.removeNodes(parentP, rightIdx, 1, root);
        }
      }
    };

    const leftBranch = getCurNode([...lcaPath, fromBranchIdx]);
    const rightBranch = getCurNode([...lcaPath, nextToBranchIdx]);
    if (
      leftBranch &&
      rightBranch &&
      isElementNode(leftBranch) &&
      isElementNode(rightBranch) &&
      canJoinElements(leftBranch, rightBranch, isInlinePred, isVoidPred)
    ) {
      const isProtectedRootPrefix =
        lcaPath.length === 0 &&
        (root === undefined || root === 'main') &&
        fromBranchIdx < rootPrefixLen;
      if (
        !isProtectedRootPrefix &&
        from.offset === 0 &&
        leftBranch.type !== rightBranch.type &&
        isEmptyBranch(leftBranch)
      ) {
        tx.removeNodes(lcaPath, fromBranchIdx, 1, root);
        const nextAtFrom = getCurNode([...lcaPath, fromBranchIdx]);
        if (nextAtFrom) {
          return {
            offset: 0,
            path: isElementNode(nextAtFrom)
              ? findFirstLeafPath(nextAtFrom.children, [
                  ...lcaPath,
                  fromBranchIdx,
                ])
              : [...lcaPath, fromBranchIdx],
          };
        }
        return from;
      }
      const leftChildCountBeforeJoin = leftBranch.children.length;
      tx.joinNodes([...lcaPath, nextToBranchIdx], root);
      const joinedBranch = getCurNode([...lcaPath, fromBranchIdx]);
      if (
        joinedBranch &&
        isElementNode(joinedBranch) &&
        leftChildCountBeforeJoin > 0 &&
        leftChildCountBeforeJoin < joinedBranch.children.length
      ) {
        const leftLeaf = joinedBranch.children[leftChildCountBeforeJoin - 1];
        const rightLeaf = joinedBranch.children[leftChildCountBeforeJoin];
        if (
          leftLeaf &&
          rightLeaf &&
          isTextNode(leftLeaf) &&
          isTextNode(rightLeaf)
        ) {
          mergeAdjacentLeaves(
            [...lcaPath, fromBranchIdx],
            leftChildCountBeforeJoin - 1,
            leftChildCountBeforeJoin,
            leftLeaf,
            rightLeaf
          );
        }
      }
    } else if (
      leftBranch &&
      rightBranch &&
      isTextNode(leftBranch) &&
      isTextNode(rightBranch)
    ) {
      mergeAdjacentLeaves(
        lcaPath,
        fromBranchIdx,
        nextToBranchIdx,
        leftBranch,
        rightBranch
      );
    }

    if (hadMultiChildContainer && lcaPath.length > 0) {
      const lcaAfter = getCurNode(lcaPath);
      if (lcaAfter && isElementNode(lcaAfter) && isEmptyBranch(lcaAfter)) {
        const containerParent = lcaPath.slice(0, -1);
        const containerIdx = lcaPath.at(-1) ?? 0;
        tx.removeNodes(containerParent, containerIdx, 1, root);
        tx.insertNodes(
          containerParent,
          containerIdx,
          [{ children: [{ text: '' }], type: defaultParagraphType }],
          root
        );
        return { offset: 0, path: [...lcaPath, 0] };
      }
    }

    return from;
  };

const resolveCoverageBoundaryDomPoint: DomRichFeaturesModule['resolveCoverageBoundaryDomPoint'] =
  (editable, node, resolveElementChain, findFirstLeafPath) => {
    const boundaryStartEl =
      node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
    const coverageBoundaryEl = boundaryStartEl?.closest<HTMLElement>(
      '[data-editor-dom-coverage-boundary]'
    );
    if (!coverageBoundaryEl || !editable.contains(coverageBoundaryEl)) {
      return null;
    }
    const edge = coverageBoundaryEl.getAttribute(
      'data-editor-dom-coverage-edge'
    );
    if (edge === 'anchor') {
      const firstHiddenSlot = coverageBoundaryEl.querySelector<HTMLElement>(
        '[data-editor-hidden-slot="true"]'
      );
      if (firstHiddenSlot) {
        const resolvedHidden = resolveElementChain(firstHiddenSlot);
        if (resolvedHidden && isElementNode(resolvedHidden.model)) {
          return {
            offset: 0,
            path: findFirstLeafPath(
              resolvedHidden.model.children,
              resolvedHidden.path
            ),
          };
        }
      }
    } else if (edge === 'owner') {
      const resolvedOwner = resolveElementChain(coverageBoundaryEl);
      if (resolvedOwner && isElementNode(resolvedOwner.model)) {
        return {
          offset: 0,
          path: findFirstLeafPath(
            resolvedOwner.model.children,
            resolvedOwner.path
          ),
        };
      }
    }
    return null;
  };

const findEventRange: DomRichFeaturesModule['findEventRange'] = (
  ctx,
  event
) => {
  const {
    blockAt,
    doc,
    editable,
    editor,
    fromDOMPoint,
    resolveDomPoint,
    resolvePoint,
    root,
    slotView,
    toEventTextRange,
  } = ctx;
  const findFirstLeafPointInNode = (node: Descendant, path: Path): Point =>
    isTextNode(node)
      ? { offset: 0, path }
      : isElementNode(node) && node.children.length > 0
        ? findFirstLeafPointInNode(node.children[0], [...path, 0])
        : { offset: 0, path };
  const findLastLeafPointInNode = (node: Descendant, path: Path): Point => {
    if (isTextNode(node)) return { offset: node.text.length, path };
    if (isElementNode(node) && node.children.length > 0) {
      const lastIdx = node.children.length - 1;
      return findLastLeafPointInNode(node.children[lastIdx], [
        ...path,
        lastIdx,
      ]);
    }
    return { offset: 0, path };
  };
  const ev = event as {
    readonly clientX?: unknown;
    readonly clientY?: unknown;
    readonly target?: unknown;
  } | null;
  const hasCoords =
    typeof ev?.clientX === 'number' &&
    typeof ev?.clientY === 'number' &&
    Number.isFinite(ev.clientX) &&
    Number.isFinite(ev.clientY);

  if (hasCoords) {
    const x = ev.clientX;
    const y = ev.clientY;
    const blockCount = editor.read.blockCount(root);
    let blockAtYIdx = -1;
    let blockAtYEl: HTMLElement | null = null;
    let firstMountedIdx = -1;
    let firstMountedEl: HTMLElement | null = null;
    let firstMountedTop = Number.POSITIVE_INFINITY;
    let lastMountedIdx = -1;
    let lastMountedEl: HTMLElement | null = null;
    let lastMountedBottom = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < blockCount; i += 1) {
      const bEl = slotView.getBlockElement(i);
      if (!bEl || !bEl.isConnected) continue;
      const bRect = bEl.getBoundingClientRect();
      if (bRect.height <= 0 && bRect.width <= 0) continue;
      if (firstMountedIdx === -1) {
        firstMountedIdx = i;
        firstMountedEl = bEl;
        firstMountedTop = bRect.top;
      }
      lastMountedIdx = i;
      lastMountedEl = bEl;
      lastMountedBottom = bRect.bottom;
      if (y >= bRect.top - 2 && y <= bRect.bottom + 2) {
        blockAtYIdx = i;
        blockAtYEl = bEl;
        break;
      }
    }
    if (blockAtYIdx === -1) {
      if (firstMountedEl && y < firstMountedTop) {
        blockAtYIdx = firstMountedIdx;
        blockAtYEl = firstMountedEl;
      } else if (lastMountedEl && y > lastMountedBottom) {
        blockAtYIdx = lastMountedIdx;
        blockAtYEl = lastMountedEl;
      }
    }

    let probeX = x;
    let lineMinLeft: number | null = null;
    const blockNode = blockAtYIdx >= 0 ? blockAt(blockAtYIdx) : null;
    const isNonVoidBlock = Boolean(
      blockNode &&
      isElementNode(blockNode) &&
      !editor.kit.schema.isVoid(blockNode.type)
    );
    if (blockAtYEl && blockNode && isNonVoidBlock) {
      const lastPt = findLastLeafPointInNode(blockNode, [blockAtYIdx]);
      let lineMaxRight: number | null = null;
      let hasLineBelow = false;
      const considerRect = (r: DOMRect | null | undefined) => {
        if (!r || (r.width <= 0 && r.height <= 0)) return;
        if (y >= r.top - 4 && y <= r.bottom + 4) {
          if (lineMaxRight === null || r.right > lineMaxRight) {
            lineMaxRight = r.right;
          }
          if (lineMinLeft === null || r.left < lineMinLeft) {
            lineMinLeft = r.left;
          }
        } else if (r.top > y + 4) {
          hasLineBelow = true;
        }
      };
      const lastDom = resolveDomPoint(lastPt);
      if (lastDom) {
        try {
          const endRange = doc.createRange();
          endRange.setStart(lastDom[0], lastDom[1]);
          endRange.collapse(true);
          considerRect(
            endRange.getClientRects()[0] ?? endRange.getBoundingClientRect()
          );
        } catch {
          // ignore transient range measurement errors
        }
      }
      try {
        const contentRange = doc.createRange();
        contentRange.selectNodeContents(blockAtYEl);
        for (const r of Array.from(contentRange.getClientRects())) {
          considerRect(r);
        }
      } catch {
        // ignore range measurement errors
      }
      for (const inlineEl of blockAtYEl.querySelectorAll<HTMLElement>(
        '[data-editor-inline="true"], [data-editor-void="true"]'
      )) {
        considerRect(inlineEl.getBoundingClientRect());
      }
      if (lineMaxRight !== null && x >= lineMaxRight - 1) {
        if (!hasLineBelow) {
          return toEventTextRange(lastPt);
        }
        const bRect = blockAtYEl.getBoundingClientRect();
        probeX = Math.max(bRect.left + 1, lineMaxRight - 1);
      }
    }

    const docAny = doc as unknown as {
      caretPositionFromPoint?: (
        cx: number,
        cy: number
      ) => { readonly offset: number; readonly offsetNode: Node } | null;
      caretRangeFromPoint?: (cx: number, cy: number) => Range | null;
    };
    let domNode: Node | null = null;
    let domOff = 0;
    if (typeof docAny.caretPositionFromPoint === 'function') {
      const pos = docAny.caretPositionFromPoint(probeX, y);
      if (pos?.offsetNode && editable.contains(pos.offsetNode)) {
        domNode = pos.offsetNode;
        domOff = pos.offset;
      }
    }
    if (!domNode && typeof docAny.caretRangeFromPoint === 'function') {
      const r = docAny.caretRangeFromPoint(probeX, y);
      if (r?.startContainer && editable.contains(r.startContainer)) {
        domNode = r.startContainer;
        domOff = r.startOffset;
      }
    }
    if (domNode) {
      const domEl =
        domNode instanceof Element ? domNode : domNode.parentElement;
      const inlineVoidEl = domEl?.closest<HTMLElement>(
        '[data-editor-inline="true"][data-editor-void="true"]'
      );
      if (
        inlineVoidEl &&
        blockAtYEl &&
        blockNode &&
        isNonVoidBlock &&
        blockAtYEl.contains(inlineVoidEl)
      ) {
        const vRect = inlineVoidEl.getBoundingClientRect();
        if (x >= vRect.left + vRect.width / 2) {
          const nextSib = inlineVoidEl.nextSibling;
          const nextPt = nextSib
            ? fromDOMPoint(
                editable,
                blockAt,
                nextSib,
                0,
                blockAtYIdx >= 0 ? blockAtYIdx : undefined
              )
            : null;
          return toEventTextRange(
            nextPt ?? findLastLeafPointInNode(blockNode, [blockAtYIdx])
          );
        }
      }
      const resolved = fromDOMPoint(
        editable,
        blockAt,
        domNode,
        domOff,
        blockAtYIdx >= 0 ? blockAtYIdx : undefined
      );
      if (resolved) return toEventTextRange(resolved);
    }

    if (blockNode && blockAtYIdx >= 0) {
      return toEventTextRange(
        lineMinLeft !== null && x <= lineMinLeft
          ? findFirstLeafPointInNode(blockNode, [blockAtYIdx])
          : findLastLeafPointInNode(blockNode, [blockAtYIdx])
      );
    }
  }

  const pt = resolvePoint(ev?.target, 0) as Point | null;
  return pt ? toEventTextRange(pt) : null;
};

const findInlineLinkEndExit: DomRichFeaturesModule['findInlineLinkEndExit'] = (
  editor,
  docVal,
  pt,
  root,
  isInlineTypeName,
  isSchemaInline,
  findLastLeafPoint
) => {
  if (
    !editor.kit.pluginsByKey.has('link') &&
    !editor.kit.pluginsByKey.has('a')
  ) {
    return null;
  }
  if (pt.path.length < 3) return null;
  const leaf = getNodeAtDoc(docVal, pt.path, root);
  if (!leaf || !isTextNode(leaf) || leaf.text.length === 0) return null;
  if (pt.offset !== leaf.text.length) return null;
  for (let depth = pt.path.length - 1; depth >= 2; depth -= 1) {
    const ancestorPath = pt.path.slice(0, depth);
    const ancestor = getNodeAtDoc(docVal, ancestorPath, root);
    if (!ancestor || !isElementNode(ancestor)) return null;
    const lastInAncestor = findLastLeafPoint(ancestor, ancestorPath);
    if (!pathEquals(lastInAncestor.path, pt.path)) return null;
    if (ancestor.type === 'link' || ancestor.type === 'a') {
      const parentPath = ancestorPath.slice(0, -1);
      const linkIdx = ancestorPath.at(-1) ?? 0;
      return {
        afterLinkPath: [...parentPath, linkIdx + 1],
        linkIdx,
        parentPath,
      };
    }
    if (!isInlineTypeName(ancestor.type, isSchemaInline)) return null;
  }
  return null;
};

const insertTextExitingInlineLink: DomRichFeaturesModule['insertTextExitingInlineLink'] =
  (tx, pt, text, params) => {
    const exit = findInlineLinkEndExit(
      params.editor,
      tx.getValue(),
      pt,
      params.root,
      params.isInlineTypeName,
      params.isSchemaInline,
      params.findLastLeafPoint
    );
    if (!exit) return null;
    const nextSib = getNodeAtDoc(
      tx.getValue(),
      exit.afterLinkPath,
      params.root
    );
    const hasMark = (leaf: TextNode): boolean => {
      for (const [k, v] of Object.entries(leaf)) {
        if (k !== 'text' && v !== undefined && v !== false) return true;
      }
      return false;
    };
    if (nextSib && isTextNode(nextSib) && !hasMark(nextSib)) {
      tx.insertText(exit.afterLinkPath, 0, text, params.root);
    } else if (nextSib && isTextNode(nextSib) && nextSib.text.length === 0) {
      const clearPatch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(nextSib)) {
        if (k !== 'text' && v !== undefined && v !== false) {
          clearPatch[k] = undefined;
        }
      }
      if (Object.keys(clearPatch).length > 0) {
        tx.setLeafMarks(exit.afterLinkPath, clearPatch, params.root);
      }
      tx.insertText(exit.afterLinkPath, 0, text, params.root);
    } else {
      tx.insertNodes(
        exit.parentPath,
        exit.linkIdx + 1,
        [{ text }],
        params.root
      );
    }
    tx.setStoredMarks(null);
    const caretAfter: Point = { offset: text.length, path: exit.afterLinkPath };
    params.commitCollapsedSelection(tx, caretAfter);
    return caretAfter;
  };

const isPathInsideHiddenSkipBoundary: DomRichFeaturesModule['isPathInsideHiddenSkipBoundary'] =
  (slotView, path) => {
    if (path.length === 0) return false;
    const blockEl = slotView.getBlockElement(path[0]);
    if (!blockEl) return false;
    const boundaryEls: HTMLElement[] = [];
    if (blockEl.hasAttribute('data-editor-dom-coverage-boundary')) {
      boundaryEls.push(blockEl);
    }
    for (const el of blockEl.querySelectorAll<HTMLElement>(
      '[data-editor-dom-coverage-boundary]'
    )) {
      boundaryEls.push(el);
    }
    for (const el of boundaryEls) {
      const selPolicy = el.getAttribute(
        'data-editor-dom-coverage-selection-policy'
      );
      if (selPolicy === 'materialize' || selPolicy === 'model') continue;
      const rawId = el.getAttribute('data-editor-dom-coverage-boundary') ?? '';
      const rangeMatch = /^boundary:([\d.]*):(\d+)-(\d+)$/.exec(rawId);
      if (rangeMatch) {
        const ownerPath =
          rangeMatch[1].length > 0 ? rangeMatch[1].split('.').map(Number) : [];
        const fromIdx = Number(rangeMatch[2]);
        const toIdx = Number(rangeMatch[3]);
        if (
          path.length > ownerPath.length &&
          ownerPath.every((seg, i) => path[i] === seg) &&
          path[ownerPath.length] >= fromIdx &&
          path[ownerPath.length] <= toIdx
        ) {
          return true;
        }
        continue;
      }
      const selfMatch = /^boundary:([\d.]+):self$/.exec(rawId);
      if (selfMatch) {
        const ownerPath = selfMatch[1].split('.').map(Number);
        if (
          path.length >= ownerPath.length &&
          ownerPath.every((seg, i) => path[i] === seg)
        ) {
          return true;
        }
      }
    }
    return false;
  };

const isSetRootOwner: DomRichFeaturesModule['isSetRootOwner'] = (
  editor,
  targetRoot
) => {
  const scanNodes = (
    nodes: readonly Descendant[]
  ): { readonly ownerType: string; readonly slot: string } | null => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      const cr = (n as { readonly childRoots?: unknown }).childRoots;
      if (cr && typeof cr === 'object' && !Array.isArray(cr)) {
        for (const [slot, rootName] of Object.entries(
          cr as Record<string, unknown>
        )) {
          if (rootName === targetRoot) {
            return { ownerType: n.type, slot };
          }
        }
      }
      if (n.children.length > 0) {
        const nested = scanNodes(n.children);
        if (nested) return nested;
      }
    }
    return null;
  };
  const docVal = editor.read.value();
  let owner = scanNodes(docVal.children);
  if (!owner && docVal.roots) {
    for (const rootList of Object.values(docVal.roots)) {
      if (!Array.isArray(rootList)) continue;
      owner = scanNodes(rootList);
      if (owner) break;
    }
  }
  if (!owner) return false;
  const isSlotSet = (cr: unknown): boolean => {
    if (!cr || typeof cr !== 'object' || Array.isArray(cr)) return false;
    const slotSpec = (cr as Record<string, unknown>)[owner.slot];
    if (!slotSpec || typeof slotSpec !== 'object') return false;
    const { structure } = slotSpec as { readonly structure?: unknown };
    return Boolean(
      structure &&
      typeof structure === 'object' &&
      (structure as { readonly kind?: unknown }).kind === 'set'
    );
  };
  const elDef = editor.kit.schema.element(owner.ownerType);
  if (isSlotSet(elDef?.contentRoots)) return true;
  if (isSlotSet(editor.kit.schema.getElementContentRoots?.(owner.ownerType))) {
    return true;
  }
  for (const entry of editor.kit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema as
      | {
          readonly elements?: Record<
            string,
            { readonly contentRoots?: unknown }
          >;
        }
      | undefined;
    if (
      rawSchema?.elements &&
      Object.hasOwn(rawSchema.elements, owner.ownerType) &&
      isSlotSet(rawSchema.elements[owner.ownerType]?.contentRoots)
    ) {
      return true;
    }
  }
  return false;
};

const isSuggestingModeActive: DomRichFeaturesModule['isSuggestingModeActive'] =
  (editor) => {
    const authoredPort = editor.getPort(AuthoredPolicyPort) as
      | {
          readonly getMode?: () => 'editing' | 'suggesting';
          readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
        }
      | undefined;
    if (authoredPort) {
      const authoredViewMode = authoredPort.getViewMode?.();
      if (authoredViewMode === 'accepted' || authoredViewMode === 'proposed') {
        return false;
      }
      return authoredPort.getMode?.() === 'suggesting';
    }
    const scopes = EDITOR_INTERNALS.get(editor)?.getViewScopeChain?.();
    if (!scopes || scopes.length === 0) return false;
    for (let i = scopes.length - 1; i >= 0; i -= 1) {
      const scope = scopes[i];
      const rawAuthored = scope.rawOptions?.authored as
        | {
            readonly intent?: unknown;
            readonly mode?: unknown;
            readonly preview?: unknown;
            readonly proposeOnly?: unknown;
          }
        | undefined;
      if (
        scope.projectionMode === 'accepted' ||
        scope.projectionMode === 'proposed' ||
        rawAuthored?.preview === 'accepted' ||
        rawAuthored?.preview === 'proposed'
      ) {
        return false;
      }
      if (
        rawAuthored?.intent === 'propose' ||
        rawAuthored?.intent === 'suggest' ||
        scope.rawOptions?.writePolicy === 'propose-only' ||
        scope.rawOptions?.proposeOnly ||
        rawAuthored?.proposeOnly ||
        rawAuthored?.mode === 'propose-only'
      ) {
        return true;
      }
      if (rawAuthored?.intent === 'edit') return false;
    }
    return false;
  };

const handleRichCharDeletePre: DomRichFeaturesModule['handleRichCharDeletePre'] =
  (ctx, activeSel, origin) => {
    const {
      commitCollapsedSelection,
      comparePoints,
      editor,
      findFirstLeafPath,
      findLastLeafPoint,
      isTableCellNode,
      isTableGridNode,
      isTableRowNode,
      isVoidBlock,
      ps,
      readNode,
      root,
      runTx,
      syncSelectionToDOM,
    } = ctx;
    const clickedPath = ps.tripleClickedBlockPath;
    if (!clickedPath) return false;
    ps.tripleClickedBlockPath = null;
    const clickedNode = readNode(clickedPath);
    if (
      !clickedNode ||
      !isElementNode(clickedNode) ||
      isTableCellNode(clickedNode) ||
      isTableRowNode(clickedNode) ||
      isTableGridNode(clickedNode) ||
      clickedNode.type === 'summary' ||
      clickedNode.type === 'detailsSummary'
    ) {
      return false;
    }
    const [fromPt, toPt] =
      comparePoints(activeSel.anchor, activeSel.focus) <= 0
        ? [activeSel.anchor, activeSel.focus]
        : [activeSel.focus, activeSel.anchor];
    const blockStart: Point = {
      offset: 0,
      path: findFirstLeafPath(clickedNode.children, clickedPath),
    };
    const blockEnd = findLastLeafPoint(clickedNode, clickedPath);
    const parentPath = clickedPath.slice(0, -1);
    const blockIdx = clickedPath.at(-1) ?? 0;
    const parentChildren =
      parentPath.length === 0
        ? editor.read.children(root)
        : (() => {
            const p = readNode(parentPath);
            return p && isElementNode(p) ? p.children : [];
          })();
    const nextSibling =
      blockIdx + 1 < parentChildren.length
        ? parentChildren[blockIdx + 1]
        : null;
    if (
      comparePoints(fromPt, blockStart) === 0 &&
      comparePoints(toPt, blockEnd) === 0 &&
      nextSibling &&
      !isTableGridNode(nextSibling) &&
      !isTableRowNode(nextSibling) &&
      !isTableCellNode(nextSibling) &&
      !(isElementNode(nextSibling) && isVoidBlock(nextSibling))
    ) {
      runTx((tx) => {
        tx.removeNodes(parentPath, blockIdx, 1, root);
        const nextBlock = getNodeAtDoc(tx.getValue(), clickedPath, root);
        const nextCaret: Point = nextBlock
          ? {
              offset: 0,
              path: isElementNode(nextBlock)
                ? findFirstLeafPath(nextBlock.children, clickedPath)
                : clickedPath,
            }
          : { offset: 0, path: [0, 0] };
        commitCollapsedSelection(tx, nextCaret);
      }, origin);
      syncSelectionToDOM();
      return true;
    }
    return false;
  };

const handleRichCharDeleteJoin: DomRichFeaturesModule['handleRichCharDeleteJoin'] =
  (ctx, params) => {
    const {
      commitCollapsedSelection,
      editor,
      findFirstLeafPath,
      findLastLeafPoint,
      isCodeBlockType,
      isInlineTypeName,
      isIsolatingBlock,
      isSchemaInline,
      isTableCellNode,
      isTableGridNode,
      isTableRowNode,
      isVoidBlock,
      root,
      runTx,
      sameTextMarks,
      stripReviewMarks,
    } = ctx;
    const {
      canJoin,
      forward,
      joinTarget,
      leftBlock,
      leftPath,
      origin,
      rightBlock,
      rightPath,
    } = params;

    if (!canJoin) {
      const isInlineContentBlock = (el: ElementNode): boolean =>
        !isVoidBlock(el) &&
        !isTableGridNode(el) &&
        !isTableRowNode(el) &&
        !isTableCellNode(el) &&
        !isIsolatingBlock(el) &&
        el.children.every(
          (ch) =>
            isTextNode(ch) ||
            (isElementNode(ch) && isInlineTypeName(ch.type, isSchemaInline))
        );
      if (
        isInlineContentBlock(rightBlock) &&
        !isInlineContentBlock(leftBlock)
      ) {
        const deepPath: number[] = [...leftPath];
        let deepNode: ElementNode = leftBlock;
        while (
          !isInlineContentBlock(deepNode) &&
          deepNode.children.length > 0 &&
          !isVoidBlock(deepNode) &&
          !isIsolatingBlock(deepNode) &&
          !isTableGridNode(deepNode) &&
          !isTableRowNode(deepNode) &&
          !isTableCellNode(deepNode)
        ) {
          const lastChildIdx = deepNode.children.length - 1;
          const lastChild = deepNode.children[lastChildIdx];
          if (!lastChild || !isElementNode(lastChild)) break;
          deepPath.push(lastChildIdx);
          deepNode = lastChild;
        }
        if (isInlineContentBlock(deepNode)) {
          const targetJoinPt = findLastLeafPoint(deepNode, deepPath);
          const rightChildren = rightBlock.children;
          const isRightSingleEmpty =
            rightChildren.length === 1 &&
            isTextNode(rightChildren[0]) &&
            rightChildren[0].text.length === 0;
          const lastTargetIdx = deepNode.children.length - 1;
          const lastTargetChild = deepNode.children[lastTargetIdx];
          const isTargetSingleEmpty =
            deepNode.children.length === 1 &&
            lastTargetChild &&
            isTextNode(lastTargetChild) &&
            lastTargetChild.text.length === 0;
          runTx((tx) => {
            if (!isRightSingleEmpty) {
              if (
                lastTargetChild &&
                isTextNode(lastTargetChild) &&
                isTextNode(rightChildren[0]) &&
                sameTextMarks(lastTargetChild, rightChildren[0])
              ) {
                if (rightChildren[0].text.length > 0) {
                  tx.insertText(
                    [...deepPath, lastTargetIdx],
                    lastTargetChild.text.length,
                    rightChildren[0].text,
                    root
                  );
                }
                if (rightChildren.length > 1) {
                  tx.insertNodes(
                    deepPath,
                    lastTargetIdx + 1,
                    rightChildren.slice(1).map((n) => stripReviewMarks(n)),
                    root
                  );
                }
              } else if (isTargetSingleEmpty) {
                tx.insertNodes(
                  deepPath,
                  1,
                  rightChildren.map((n) => stripReviewMarks(n)),
                  root
                );
                tx.removeNodes(deepPath, 0, 1, root);
              } else {
                tx.insertNodes(
                  deepPath,
                  deepNode.children.length,
                  rightChildren.map((n) => stripReviewMarks(n)),
                  root
                );
              }
            }
            tx.removeNodes(
              rightPath.slice(0, -1),
              rightPath.at(-1) ?? 0,
              1,
              root
            );
            commitCollapsedSelection(tx, targetJoinPt);
          }, `${origin}Join`);
          return true;
        }
      }
      return false;
    }

    if (
      forward &&
      isCodeBlockType(rightBlock.type) &&
      rightBlock.children.length > 0 &&
      isTextNode(rightBlock.children[0])
    ) {
      const firstLeaf = rightBlock.children[0];
      const nl = firstLeaf.text.indexOf('\n');
      if (nl !== -1) {
        const lineText = firstLeaf.text.slice(0, nl);
        runTx((tx) => {
          if (lineText.length > 0) {
            tx.insertText(joinTarget.path, joinTarget.offset, lineText, root);
          }
          tx.deleteText([...rightPath, 0], 0, nl + 1, root);
          commitCollapsedSelection(tx, joinTarget);
        }, `${origin}Join`);
        return true;
      }
    }

    const isEmptyPlainBlock = (el: ElementNode): boolean =>
      el.children.length > 0 &&
      el.children.every((ch) => isTextNode(ch) && ch.text.length === 0);
    if (!forward && isEmptyPlainBlock(leftBlock)) {
      let explicitDecision: boolean | undefined;
      for (const entry of editor.kit.pluginsOrdered) {
        const spec = entry.handle.spec as unknown as {
          readonly node?: { readonly type?: string };
          readonly options?: {
            readonly rules?: {
              readonly merge?: { readonly removeEmpty?: unknown };
            };
          };
          readonly rules?: {
            readonly merge?: { readonly removeEmpty?: unknown };
          };
        };
        const entryOpts = (
          entry as unknown as {
            readonly options?: {
              readonly rules?: {
                readonly merge?: { readonly removeEmpty?: unknown };
              };
            };
          }
        ).options;
        const matchesType =
          entry.handle.key === leftBlock.type ||
          spec.node?.type === leftBlock.type;
        if (!matchesType) continue;
        const rule =
          entryOpts?.rules?.merge?.removeEmpty ??
          spec.options?.rules?.merge?.removeEmpty ??
          spec.rules?.merge?.removeEmpty;
        if (typeof rule === 'boolean') {
          explicitDecision = rule;
        } else if (typeof rule === 'function') {
          const res = (
            rule as (ctx: {
              readonly editor: Editor;
              readonly node: ElementNode;
              readonly path: Path;
            }) => unknown
          )({ editor, node: leftBlock, path: leftPath });
          if (typeof res === 'boolean') explicitDecision = res;
        }
      }
      const shouldRemove =
        explicitDecision !== undefined
          ? explicitDecision
          : leftBlock.type === 'heading' || /^h[1-6]$/.test(leftBlock.type);
      if (shouldRemove) {
        const nextCaret: Point = {
          offset: 0,
          path: findFirstLeafPath(rightBlock.children, leftPath),
        };
        runTx((tx) => {
          tx.removeNodes(leftPath.slice(0, -1), leftPath.at(-1) ?? 0, 1, root);
          commitCollapsedSelection(tx, nextCaret);
        }, `${origin}RemoveEmpty`);
        return true;
      }
    }
    return false;
  };

const handleRichSelectionChangeClamps: DomRichFeaturesModule['handleRichSelectionChangeClamps'] =
  (ctx, params) => {
    const {
      applyClampedSelection,
      comparePoints,
      editable,
      editor,
      findEnclosingBlockEl,
      findFirstLeafPath,
      getBlock,
      getMemberEdgePoint,
      isInlineTypeName,
      isInsideNestedEditorRoot,
      isSchemaInline,
      isSetRoot,
      isVoidBlock,
      ps,
      readNode,
      root,
      withRoot,
    } = ctx;
    const { anchor, domSel, focus, hintIdx } = params;

    const nestedFocusRoot = isInsideNestedEditorRoot(
      editable,
      domSel.focusNode
    );
    if (nestedFocusRoot) {
      const nestedBlockEl = findEnclosingBlockEl(
        editable,
        nestedFocusRoot,
        hintIdx
      );
      if (nestedBlockEl && typeof nestedBlockEl.__edBlockIdx === 'number') {
        const nestedIdx = nestedBlockEl.__edBlockIdx;
        const nestedBlock = getBlock(nestedIdx);
        let clampedFocus: Point | null = null;
        if (
          nestedBlock &&
          isElementNode(nestedBlock) &&
          isVoidBlock(nestedBlock) &&
          !isInlineTypeName(nestedBlock.type, isSchemaInline)
        ) {
          clampedFocus = {
            offset: 0,
            path: findFirstLeafPath(nestedBlock.children, [nestedIdx]),
          };
        } else {
          const totalBlocks = editor.read.blockCount(root);
          if (anchor.path[0] < nestedIdx) {
            clampedFocus =
              nestedIdx + 1 < totalBlocks
                ? getMemberEdgePoint(nestedIdx + 1, false)
                : getMemberEdgePoint(anchor.path[0], true);
          } else if (anchor.path[0] > nestedIdx) {
            clampedFocus =
              nestedIdx - 1 >= 0
                ? getMemberEdgePoint(nestedIdx - 1, true)
                : getMemberEdgePoint(anchor.path[0], false);
          }
        }
        if (clampedFocus) {
          applyClampedSelection(anchor, clampedFocus);
        }
      }
      return { handled: true, resolvedFocus: null };
    }

    if (isSetRoot()) {
      if (ps.pendingKeyNavClamp !== null && !ps.pointerDownInDoc) {
        const clamp = ps.pendingKeyNavClamp;
        ps.pendingKeyNavClamp = null;
        if (
          !focus ||
          anchor.path[0] !== clamp.memberIdx ||
          focus.path[0] !== clamp.memberIdx
        ) {
          const movedBefore = focus
            ? focus.path[0] < clamp.memberIdx
            : anchor.path[0] !== clamp.memberIdx
              ? anchor.path[0] < clamp.memberIdx
              : Boolean(
                  domSel.anchorNode &&
                  domSel.focusNode &&
                  domSel.anchorNode.compareDocumentPosition(domSel.focusNode) &
                    2
                );
          const edgePt = getMemberEdgePoint(clamp.memberIdx, !movedBefore);
          if (edgePt) {
            applyClampedSelection(
              clamp.shiftKey ? clamp.anchor : edgePt,
              edgePt
            );
            return { handled: true, resolvedFocus: null };
          }
        }
      }
      const memberIdx =
        ps.pointerDownInEditable && ps.pointerAnchorMemberIdx !== null
          ? ps.pointerAnchorMemberIdx
          : anchor.path[0];
      if (!focus) {
        const draggedBefore = Boolean(
          domSel.anchorNode &&
          domSel.focusNode &&
          domSel.anchorNode.compareDocumentPosition(domSel.focusNode) & 2
        );
        const edgePt = getMemberEdgePoint(memberIdx, !draggedBefore);
        if (edgePt) applyClampedSelection(anchor, edgePt);
        return { handled: true, resolvedFocus: null };
      }
      if (anchor.path[0] !== memberIdx || focus.path[0] !== memberIdx) {
        if (anchor.path[0] === memberIdx) {
          const edgePt = getMemberEdgePoint(
            memberIdx,
            !(focus.path[0] < memberIdx)
          );
          if (edgePt) applyClampedSelection(anchor, edgePt);
          return { handled: true, resolvedFocus: null };
        }
        if (focus.path[0] === memberIdx) {
          const edgePt = getMemberEdgePoint(
            memberIdx,
            !(anchor.path[0] < memberIdx)
          );
          if (edgePt) applyClampedSelection(edgePt, focus);
          return { handled: true, resolvedFocus: null };
        }
      }
    }

    if (!focus) return { handled: true, resolvedFocus: null };

    let resolvedFocus = focus;
    if (
      !domSel.isCollapsed &&
      comparePoints(anchor, resolvedFocus) < 0 &&
      resolvedFocus.path.length >= 3 &&
      (ps.pointerDownInEditable || ps.pointerUpSelectionSync) &&
      ps.hasDragClientPos
    ) {
      const inlinePath = resolvedFocus.path.slice(0, -1);
      const inlineNode = readNode(inlinePath);
      const leafIdx = resolvedFocus.path.at(-1) ?? 0;
      const focusLeaf = readNode(resolvedFocus.path);
      if (
        inlineNode &&
        isElementNode(inlineNode) &&
        isInlineTypeName(inlineNode.type, isSchemaInline) &&
        leafIdx === inlineNode.children.length - 1 &&
        focusLeaf &&
        isTextNode(focusLeaf) &&
        resolvedFocus.offset >= focusLeaf.text.length
      ) {
        const blockPath = inlinePath.slice(0, -1);
        const inlineIdx = inlinePath.at(-1) ?? 0;
        const trailingSibPath = [...blockPath, inlineIdx + 1];
        const trailingSib = readNode(trailingSibPath);
        if (trailingSib && isTextNode(trailingSib)) {
          const focusEl =
            domSel.focusNode && domSel.focusNode.nodeType === 1
              ? (domSel.focusNode as HTMLElement)
              : (domSel.focusNode?.parentElement ?? null);
          const inlineDomEl =
            focusEl?.closest<HTMLElement>(
              '[data-editor-node="element"], [data-editor-widget="element"], a'
            ) ?? null;
          const rects = inlineDomEl?.getClientRects?.();
          const lastRect =
            rects && rects.length > 0
              ? rects.item(rects.length - 1)
              : inlineDomEl?.getBoundingClientRect?.();
          if (
            lastRect &&
            lastRect.width > 0 &&
            (ps.lastDragClientY > lastRect.bottom ||
              (ps.lastDragClientY >= lastRect.top - 4 &&
                ps.lastDragClientY <= lastRect.bottom + 4 &&
                ps.lastDragClientX >= lastRect.right))
          ) {
            resolvedFocus = withRoot({ offset: 0, path: trailingSibPath });
          }
        }
      }
    }
    return { handled: false, resolvedFocus };
  };

const mergeCompositionStartHistory: DomRichFeaturesModule['mergeCompositionStartHistory'] =
  (editor) => {
    const hist = editor.getPort(HistoryReplayPort);
    const rawJson = hist?.toJSON?.() as
      | {
          readonly redos?: readonly unknown[];
          readonly schema?: Record<string, unknown>;
          readonly undos?: ReadonlyArray<Record<string, unknown>>;
          readonly version?: number;
        }
      | undefined;
    if (
      hist?.restore &&
      rawJson &&
      Array.isArray(rawJson.undos) &&
      rawJson.undos.length >= 2
    ) {
      const prevEntry = rawJson.undos.at(-2);
      const lastEntry = rawJson.undos.at(-1);
      if (
        prevEntry?.origin === 'input:compositionStart' &&
        lastEntry?.origin === 'input:compositionEnd'
      ) {
        const mergedEntry = {
          ...lastEntry,
          effects: [
            ...(Array.isArray(prevEntry.effects) ? prevEntry.effects : []),
            ...(Array.isArray(lastEntry.effects) ? lastEntry.effects : []),
          ],
          selectionAfter: lastEntry.selectionAfter,
          selectionBefore: prevEntry.selectionBefore,
          steps: [
            ...(Array.isArray(lastEntry.steps) ? lastEntry.steps : []),
            ...(Array.isArray(prevEntry.steps) ? prevEntry.steps : []),
          ],
        };
        hist.restore({
          ...rawJson,
          undos: [...rawJson.undos.slice(0, -2), mergedEntry],
        });
      }
    }
  };

const relocateCompositionSelection: DomRichFeaturesModule['relocateCompositionSelection'] =
  (commit, nextSel, root, findFirstLeafPath, findLastLeafPoint) => {
    const afterDoc = commit.after;
    const rootChildren = root
      ? afterDoc.roots && Object.hasOwn(afterDoc.roots, root)
        ? afterDoc.roots[root]
        : []
      : afterDoc.children;
    let relocated: Point | null = null;
    let searchPath = nextSel.anchor.path;
    while (searchPath.length > 0 && !relocated) {
      const parentPath = searchPath.slice(0, -1);
      const idx = searchPath.at(-1) ?? 0;
      const siblings =
        parentPath.length === 0
          ? rootChildren
          : (() => {
              const pNode = getNodeAtDoc(afterDoc, parentPath, root);
              return pNode && isElementNode(pNode) ? pNode.children : null;
            })();
      if (siblings && siblings.length > 0) {
        if (idx > 0) {
          const prevIdx = Math.min(idx - 1, siblings.length - 1);
          relocated = findLastLeafPoint(siblings[prevIdx], [
            ...parentPath,
            prevIdx,
          ]);
        } else {
          const sib = siblings[0];
          relocated = isTextNode(sib)
            ? { offset: 0, path: [...parentPath, 0] }
            : {
                offset: 0,
                path: findFirstLeafPath(sib.children, [...parentPath, 0]),
              };
        }
        break;
      }
      searchPath = parentPath;
    }
    if (!relocated && rootChildren.length > 0) {
      relocated = { offset: 0, path: findFirstLeafPath(rootChildren, []) };
    }
    return relocated;
  };

const relocateDraggedTextRich: DomRichFeaturesModule['relocateDraggedTextRich'] =
  (ctx, from, to, dropPt, draggedSlice, movedText) => {
    const {
      commitCollapsedSelection,
      comparePoints,
      deleteSelectionInTx,
      resolveBlockPathForPoint,
      root,
      runTx,
      syncSelectionToDOM,
    } = ctx;
    runTx(
      (tx) => {
        const sel: TextSelection = {
          anchor: from,
          focus: to,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        };
        const fromBlockPath = resolveBlockPathForPoint(from);
        const toBlockPath = resolveBlockPathForPoint(to);
        const fromParent = fromBlockPath.slice(0, -1);
        const toParent = toBlockPath.slice(0, -1);
        const fromBlockIdx = fromBlockPath.at(-1) ?? 0;
        const toBlockIdx = toBlockPath.at(-1) ?? 0;
        const getSibs = (docVal: ReturnType<Transaction['getValue']>) =>
          fromParent.length === 0
            ? tx.children(root)
            : (() => {
                const p = getNodeAtDoc(docVal, fromParent, root);
                return p && isElementNode(p) ? p.children : [];
              })();
        const beforeDoc = tx.getValue();
        const beforeSibs = getSibs(beforeDoc);
        const fromBlockNode = getNodeAtDoc(beforeDoc, fromBlockPath, root);
        const fromStart = tx.points.start(fromBlockPath, root);
        const toEnd = tx.points.end(toBlockPath, root);
        const removedCount = toBlockIdx - fromBlockIdx + 1;
        const isWholeSiblingBlocks = Boolean(
          pathEquals(fromParent, toParent) &&
          fromBlockIdx <= toBlockIdx &&
          beforeSibs.length > removedCount &&
          fromStart &&
          pathEquals(from.path, fromStart.path) &&
          from.offset === fromStart.offset &&
          toEnd &&
          pathEquals(to.path, toEnd.path) &&
          to.offset === toEnd.offset &&
          (removedCount > 1 ||
            (fromBlockNode &&
              isElementNode(fromBlockNode) &&
              (typeof fromBlockNode.listType === 'string' ||
                typeof fromBlockNode.listStyleType === 'string')))
        );
        const measureBlock = (
          docVal: ReturnType<Transaction['getValue']>,
          blockPath: Path,
          pt?: Point,
          targetOff?: number
        ) => {
          let total = 0;
          let charOff = -1;
          let resolved: Point | null = null;
          let lastLeaf: { path: Path; len: number } | null = null;
          const walk = (n: Descendant | null | undefined, p: Path) => {
            if (!n) return;
            if (isTextNode(n)) {
              const len = n.text.length;
              if (pt && charOff < 0 && pathEquals(p, pt.path)) {
                charOff = total + pt.offset;
              }
              if (
                targetOff !== undefined &&
                !resolved &&
                targetOff <= total + len
              ) {
                resolved = { offset: Math.max(0, targetOff - total), path: p };
              }
              lastLeaf = { len, path: p };
              total += len;
              return;
            }
            if (isElementNode(n)) {
              for (let i = 0; i < n.children.length; i += 1) {
                walk(n.children[i], [...p, i]);
              }
            }
          };
          walk(getNodeAtDoc(docVal, blockPath, root), blockPath);
          const fallback = lastLeaf
            ? {
                offset: (lastLeaf as { len: number; path: Path }).len,
                path: (lastLeaf as { len: number; path: Path }).path,
              }
            : null;
          return {
            charOffset: charOff >= 0 ? charOff : total,
            point: resolved ?? fallback,
            totalLen: total,
          };
        };
        const dropBlockPath = resolveBlockPathForPoint(dropPt);
        const dropM = measureBlock(beforeDoc, dropBlockPath, dropPt);
        const fromM = measureBlock(beforeDoc, fromBlockPath, from);
        const toM = measureBlock(beforeDoc, toBlockPath, to);
        const dropAfterSel = comparePoints(dropPt, to) > 0;
        if (isWholeSiblingBlocks) {
          tx.removeNodes(fromParent, fromBlockIdx, removedCount, root);
        } else {
          deleteSelectionInTx(tx, sel, 'delete');
        }
        const afterDoc = tx.getValue();
        const actualBlocksRemoved = Math.max(
          0,
          beforeSibs.length - getSibs(afterDoc).length
        );
        let targetPt = dropPt;
        const shiftDropPath = () => {
          const d = fromParent.length;
          if (
            dropPt.path.length > d &&
            fromParent.every((seg, i) => dropPt.path[i] === seg) &&
            dropPt.path[d] > toBlockIdx
          ) {
            const nextPath = dropPt.path.slice();
            nextPath[d] -= actualBlocksRemoved;
            return { offset: dropPt.offset, path: nextPath };
          }
          return dropPt;
        };
        if (isWholeSiblingBlocks) {
          if (dropAfterSel && actualBlocksRemoved > 0) {
            targetPt = shiftDropPath();
          }
        } else if (
          pathEquals(fromBlockPath, toBlockPath) &&
          pathEquals(dropBlockPath, fromBlockPath)
        ) {
          const afterTotal = measureBlock(afterDoc, dropBlockPath).totalLen;
          const nextOff = dropAfterSel
            ? Math.max(
                0,
                dropM.charOffset - Math.max(0, dropM.totalLen - afterTotal)
              )
            : dropM.charOffset;
          targetPt =
            measureBlock(afterDoc, dropBlockPath, undefined, nextOff).point ??
            dropPt;
        } else if (
          dropAfterSel &&
          pathEquals(fromParent, toParent) &&
          fromBlockIdx < toBlockIdx
        ) {
          if (actualBlocksRemoved > 0) {
            if (pathEquals(dropBlockPath, toBlockPath)) {
              const nextOff =
                fromM.charOffset +
                Math.max(0, dropM.charOffset - toM.charOffset);
              targetPt = measureBlock(
                afterDoc,
                fromBlockPath,
                undefined,
                nextOff
              ).point ?? {
                offset: from.offset + (dropPt.offset - to.offset),
                path: from.path,
              };
            } else {
              targetPt = shiftDropPath();
            }
          } else if (pathEquals(dropBlockPath, toBlockPath)) {
            const afterLen = measureBlock(afterDoc, dropBlockPath).totalLen;
            targetPt =
              measureBlock(
                afterDoc,
                dropBlockPath,
                undefined,
                Math.max(
                  0,
                  dropM.charOffset - Math.max(0, dropM.totalLen - afterLen)
                )
              ).point ?? dropPt;
          }
        }
        const targetLeaf = getNodeAtDoc(afterDoc, targetPt.path, root);
        const safeTargetPt: Point = {
          offset:
            targetLeaf && isTextNode(targetLeaf)
              ? Math.max(0, Math.min(targetPt.offset, targetLeaf.text.length))
              : targetPt.offset,
          path: targetPt.path,
        };
        if (draggedSlice && draggedSlice.content.length > 0) {
          const targetSel: TextSelection = {
            anchor: safeTargetPt,
            focus: safeTargetPt,
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          };
          commitCollapsedSelection(tx, safeTargetPt);
          tx.slice.replace(draggedSlice, {
            at: targetSel,
            ...(root !== undefined ? { root } : {}),
          });
        } else if (movedText) {
          tx.insertText(
            safeTargetPt.path,
            safeTargetPt.offset,
            movedText,
            root
          );
          commitCollapsedSelection(tx, {
            offset: safeTargetPt.offset + movedText.length,
            path: safeTargetPt.path,
          });
        }
      },
      'dom:drag-text',
      false
    );
    syncSelectionToDOM();
  };

const resetWholeRootAfterDelete: DomRichFeaturesModule['resetWholeRootAfterDelete'] =
  (tx, root, params) => {
    const valAfter = tx.getValue();
    const rootNodesAfter = root
      ? valAfter.roots && Object.hasOwn(valAfter.roots, root)
        ? valAfter.roots[root]
        : []
      : valAfter.children;
    if (rootNodesAfter.length !== 1) return { nextPt: null, reset: false };
    let reset = false;
    while (true) {
      const top = getNodeAtDoc(tx.getValue(), [0], root);
      if (
        !top ||
        !isElementNode(top) ||
        params.isVoidBlock(top) ||
        params.isTableGridNode(top) ||
        top.children.length !== 1 ||
        !isElementNode(top.children[0]) ||
        params.isInlineTypeName(top.children[0].type, params.isSchemaInline) ||
        params.isVoidBlock(top.children[0])
      ) {
        break;
      }
      tx.nodes.unwrap({ at: [0], ...(root ? { root } : {}) });
      reset = true;
    }
    const kept = getNodeAtDoc(tx.getValue(), [0], root);
    if (
      kept &&
      isElementNode(kept) &&
      !params.isVoidBlock(kept) &&
      !params.isTableGridNode(kept) &&
      kept.children.every((c) => isTextNode(c) && c.text.length === 0)
    ) {
      const defaultType = params.getDefaultParagraphType();
      const patch: Record<string, unknown> = {};
      if (kept.type !== defaultType) patch.type = defaultType;
      for (const k of Object.keys(kept)) {
        if (k !== 'children' && k !== 'id' && k !== 'type') {
          patch[k] = undefined;
        }
      }
      if (Object.keys(patch).length > 0) {
        tx.setNodeProps([0], patch, root);
        reset = true;
      }
      return { nextPt: { offset: 0, path: [0, 0] }, reset };
    }
    return { nextPt: null, reset };
  };

const splitObjectBlockOnEnter: DomRichFeaturesModule['splitObjectBlockOnEnter'] =
  (tx, params) => {
    const {
      blockPath,
      commitCollapsedSelection,
      curBlockForEnter,
      getDefaultParagraphType,
      pt,
      root,
      splitInline,
    } = params;
    const trailingLeaves: Descendant[] = [];
    const leafIdx = pt.path.at(-1) ?? 0;
    const splitLeaf = getNodeAtDoc(tx.getValue(), pt.path, root);
    if (
      splitLeaf &&
      isTextNode(splitLeaf) &&
      pt.offset < splitLeaf.text.length
    ) {
      const tailText = splitLeaf.text.slice(pt.offset);
      tx.deleteText(pt.path, pt.offset, tailText.length, root);
      trailingLeaves.push({ ...splitLeaf, text: tailText });
    }
    if (curBlockForEnter.children.length > leafIdx + 1 && !splitInline) {
      for (
        let ci = leafIdx + 1;
        ci < curBlockForEnter.children.length;
        ci += 1
      ) {
        trailingLeaves.push(curBlockForEnter.children[ci]);
      }
      tx.removeNodes(
        blockPath,
        leafIdx + 1,
        curBlockForEnter.children.length - (leafIdx + 1),
        root
      );
    }
    const nextParentPath = blockPath.slice(0, -1);
    const nextInsertIdx = (blockPath.at(-1) ?? 0) + 1;
    const nextBlockPath: Path = [...nextParentPath, nextInsertIdx];
    tx.insertNodes(
      nextParentPath,
      nextInsertIdx,
      [
        {
          children: trailingLeaves.length > 0 ? trailingLeaves : [{ text: '' }],
          type: getDefaultParagraphType(),
        },
      ],
      root
    );
    commitCollapsedSelection(tx, { offset: 0, path: [...nextBlockPath, 0] });
  };

const ATTR_DECORATED_CONTENT_R = 'data-editor-decorated-content';
const ATTR_LEAF_SLICE_R = 'data-editor-leaf-slice';
const ATTR_LEAF_REL_PATH_R = 'data-editor-leaf-rel-path';
const ATTR_DECORATION_WIDGET_R = 'data-editor-decoration-widget';
const ATTR_DECORATION_REPLACE_R = 'data-editor-decoration-replace';

function parseSliceRangeR(
  raw: string | null
): readonly [number, number] | null {
  if (!raw) return null;
  const colon = raw.indexOf(':');
  if (colon <= 0) return null;
  const start = Number(raw.slice(0, colon));
  const end = Number(raw.slice(colon + 1));
  return Number.isFinite(start) && Number.isFinite(end) ? [start, end] : null;
}

function parseRelPathR(raw: string | null): Path {
  if (!raw) return [0];
  const parts = raw.split(',').map(Number);
  return parts.length > 0 && parts.every(Number.isFinite) ? parts : [0];
}

function findFirstTextNodeR(node: Node): globalThis.Text | null {
  if (node.nodeType === 3) return node as globalThis.Text;
  for (const child of node.childNodes as unknown as Iterable<Node>) {
    const found = findFirstTextNodeR(child);
    if (found) return found;
  }
  return null;
}

const findDecoratedContentContainer: DomRichFeaturesModule['findDecoratedContentContainer'] =
  (parent) => {
    if (parent.getAttribute(ATTR_DECORATED_CONTENT_R) === 'true') return parent;
    const walk = (el: HTMLElement): HTMLElement | null => {
      for (const sub of el.children as unknown as Iterable<HTMLElement>) {
        if (sub.getAttribute(ATTR_DECORATED_CONTENT_R) === 'true') return sub;
        if (
          sub.hasAttribute('data-widget-key') ||
          sub.getAttribute('data-editor-widget') === 'element'
        ) {
          continue;
        }
        const nested = walk(sub);
        if (nested) return nested;
      }
      return null;
    };
    return walk(parent);
  };

const toDecoratedDOMPoint: DomRichFeaturesModule['toDecoratedDOMPoint'] = (
  decoratedRoot,
  relPath,
  offset,
  preferAfterBoundary = false
) => {
  const relKey = relPath.join(',');
  const slices = Array.from(
    decoratedRoot.querySelectorAll<HTMLElement>(`[${ATTR_LEAF_SLICE_R}]`)
  ).filter((el) => (el.getAttribute(ATTR_LEAF_REL_PATH_R) ?? '0') === relKey);
  if (slices.length === 0) return null;
  let bestFallback: readonly [Node, number] | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < slices.length; i += 1) {
    const sliceEl = slices[i];
    const bounds = parseSliceRangeR(sliceEl.getAttribute(ATTR_LEAF_SLICE_R));
    if (!bounds) continue;
    const [start, end] = bounds;
    const tn = findFirstTextNodeR(sliceEl);
    if (offset >= start && offset <= end) {
      if (preferAfterBoundary && offset === end && i + 1 < slices.length) {
        const nextBounds = parseSliceRangeR(
          slices[i + 1].getAttribute(ATTR_LEAF_SLICE_R)
        );
        if (nextBounds && nextBounds[0] === end) continue;
      }
      return tn
        ? [tn, Math.max(0, Math.min(offset - start, tn.data.length))]
        : [sliceEl, 0];
    }
    const dist = offset < start ? start - offset : offset - end;
    if (dist < bestDist) {
      bestDist = dist;
      const clamped = offset < start ? 0 : tn ? tn.data.length : 0;
      bestFallback = tn ? [tn, clamped] : [sliceEl, 0];
    }
  }
  return bestFallback;
};

const resolveDecoratedDOMPoint: DomRichFeaturesModule['resolveDecoratedDOMPoint'] =
  (editable, node, offset) => {
    if (!node || !editable.contains(node)) return null;
    const startEl =
      node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
    if (!startEl) return null;
    const decoratedRoot = startEl.closest<HTMLElement>(
      `[${ATTR_DECORATED_CONTENT_R}="true"]`
    );
    if (!decoratedRoot || !editable.contains(decoratedRoot)) return null;
    let blockEl: HTMLElement | null = decoratedRoot;
    while (blockEl && blockEl.parentElement !== editable) {
      blockEl = blockEl.parentElement;
    }
    if (!blockEl) return null;
    let blockIdx = (blockEl as EditorDomElement).__edBlockIdx;
    if (
      typeof blockIdx !== 'number' ||
      editable.children[blockIdx] !== blockEl
    ) {
      blockIdx = Array.prototype.indexOf.call(editable.children, blockEl);
      if (blockIdx < 0) return null;
      (blockEl as EditorDomElement).__edBlockIdx = blockIdx;
    }
    const sliceEl = startEl.closest<HTMLElement>(`[${ATTR_LEAF_SLICE_R}]`);
    if (sliceEl && decoratedRoot.contains(sliceEl)) {
      const bounds = parseSliceRangeR(sliceEl.getAttribute(ATTR_LEAF_SLICE_R));
      if (bounds) {
        const [start, end] = bounds;
        const relPath = parseRelPathR(
          sliceEl.getAttribute(ATTR_LEAF_REL_PATH_R)
        );
        const localOff =
          node.nodeType === 3
            ? Math.max(0, offset)
            : offset > 0
              ? end - start
              : 0;
        return {
          offset: Math.max(start, Math.min(end, start + localOff)),
          path: [blockIdx, ...relPath],
        };
      }
    }
    const replaceEl = startEl.closest<HTMLElement>(
      `[${ATTR_DECORATION_REPLACE_R}="true"]`
    );
    if (replaceEl && decoratedRoot.contains(replaceEl)) {
      const rStart = Number(
        replaceEl.getAttribute('data-editor-replace-start')
      );
      const rEnd = Number(replaceEl.getAttribute('data-editor-replace-end'));
      if (Number.isFinite(rStart) && Number.isFinite(rEnd)) {
        return {
          offset: offset > 0 ? rEnd : rStart,
          path: [
            blockIdx,
            ...parseRelPathR(replaceEl.getAttribute(ATTR_LEAF_REL_PATH_R)),
          ],
        };
      }
    }
    const widgetEl = startEl.closest<HTMLElement>(
      `[${ATTR_DECORATION_WIDGET_R}="true"]`
    );
    if (widgetEl && decoratedRoot.contains(widgetEl)) {
      const wOff = Number(
        widgetEl.getAttribute('data-editor-decoration-offset')
      );
      if (Number.isFinite(wOff)) {
        return {
          offset: wOff,
          path: [
            blockIdx,
            ...parseRelPathR(widgetEl.getAttribute(ATTR_LEAF_REL_PATH_R)),
          ],
        };
      }
    }
    if (node === decoratedRoot) {
      const kids = decoratedRoot.childNodes;
      const target =
        offset < kids.length
          ? kids.item(offset)
          : kids.length > 0
            ? kids.item(kids.length - 1)
            : null;
      if (target instanceof HTMLElement) {
        const bounds = parseSliceRangeR(target.getAttribute(ATTR_LEAF_SLICE_R));
        if (bounds) {
          return {
            offset: offset >= kids.length ? bounds[1] : bounds[0],
            path: [
              blockIdx,
              ...parseRelPathR(target.getAttribute(ATTR_LEAF_REL_PATH_R)),
            ],
          };
        }
        const rStart = Number(target.getAttribute('data-editor-replace-start'));
        const rEnd = Number(target.getAttribute('data-editor-replace-end'));
        if (Number.isFinite(rStart) && Number.isFinite(rEnd)) {
          return {
            offset: offset >= kids.length ? rEnd : rStart,
            path: [
              blockIdx,
              ...parseRelPathR(target.getAttribute(ATTR_LEAF_REL_PATH_R)),
            ],
          };
        }
      }
    }
    return null;
  };

const wrappersMatchDom: DomRichFeaturesModule['wrappersMatchDom'] = (
  domEl,
  rawWrappers
) => {
  const validWrappers = Array.isArray(rawWrappers)
    ? rawWrappers.filter((w) => !VOID_TAGS.has(sanitizeTag(w.tag, 'div')))
    : [];
  if (validWrappers.length > 0 !== domEl.hasAttribute('data-dom-wrappers')) {
    return false;
  }
  let cur: HTMLElement = domEl;
  for (let i = 0; i < validWrappers.length; i += 1) {
    let child: HTMLElement | null = null;
    for (const candidate of cur.children as unknown as Iterable<HTMLElement>) {
      if (
        candidate.hasAttribute('data-foreign-surface') ||
        candidate.hasAttribute('data-table-overlay') ||
        candidate.hasAttribute('data-editor-root-chrome-ignore') ||
        candidate.getAttribute('data-editor-decoration-widget') === 'true'
      ) {
        continue;
      }
      if (child !== null) return false;
      child = candidate;
    }
    const w = validWrappers[i];
    if (
      !child ||
      child.getAttribute('data-editor-node') === 'element' ||
      child.hasAttribute('data-widget-key') ||
      child.getAttribute('data-editor-widget') === 'element' ||
      child.tagName !== sanitizeTag(w.tag, 'div').toUpperCase() ||
      (i === validWrappers.length - 1) !==
        (child.getAttribute('data-dom-content') === 'true')
    ) {
      return false;
    }
    const resolved = resolveSanitizedAttrs(w.attrs, w.className, w.style);
    const ignorePassiveTableRuntimeStyle =
      resolved.style === '' &&
      child.tagName === 'TABLE' &&
      child.getAttribute('data-table-passive') === 'true';
    if (
      (child.className || '') !== resolved.className ||
      (!ignorePassiveTableRuntimeStyle &&
        (child.getAttribute('style') ?? '') !== resolved.style)
    ) {
      return false;
    }
    let matchedSpecAttrCount = 0;
    for (const attr of Array.from(child.attributes)) {
      const lower = attr.name.toLowerCase();
      if (
        lower === 'class' ||
        lower === 'style' ||
        isProtectedEditorAttr(lower)
      ) {
        continue;
      }
      const specEntry = resolved.attrs.get(lower);
      if (specEntry !== undefined) {
        if (specEntry.value !== attr.value) return false;
        matchedSpecAttrCount += 1;
        continue;
      }
      if (lower === 'dir' || lower.startsWith('data-table-')) continue;
      return false;
    }
    if (matchedSpecAttrCount !== resolved.attrs.size) return false;
    cur = child;
  }
  return true;
};

const patchMixedInlineRefreshRich: DomRichFeaturesModule['patchMixedInlineRefreshRich'] =
  (
    container,
    directEls,
    isChrome,
    lastNonEmptyIdx,
    newNode,
    patchEl,
    path,
    pushLeaf,
    reconcileSlice
  ) => {
    const modelElems: Array<{
      readonly child: ElementNode;
      readonly index: number;
    }> = [];
    const modelSegments: Array<
      Array<{ readonly index: number; readonly leaf: TextNode }>
    > = [[]];
    for (let i = 0; i < newNode.children.length; i += 1) {
      const ch = newNode.children[i];
      if (isElementNode(ch)) {
        modelElems.push({ child: ch, index: i });
        modelSegments.push([]);
      } else {
        modelSegments.at(-1)?.push({ index: i, leaf: ch });
      }
    }
    if (
      directEls.length !== modelElems.length ||
      !directEls.every((el) => el.parentNode === container)
    ) {
      return false;
    }
    const patchedEls = modelElems.map((m, k) =>
      patchEl(directEls[k], m.child, [...path, m.index])
    );
    for (let s = 0; s < modelSegments.length; s += 1) {
      const segLeaves = modelSegments[s];
      const prevEl = s > 0 ? patchedEls[s - 1] : null;
      const nextEl = s < patchedEls.length ? patchedEls[s] : null;
      const segDom: ChildNode[] = [];
      for (
        let cur: ChildNode | null = prevEl
          ? prevEl.nextSibling
          : container.firstChild;
        cur && cur !== nextEl;
        cur = cur.nextSibling
      ) {
        if (cur.nodeType === 3 || (cur.nodeType === 1 && !isChrome(cur))) {
          segDom.push(cur);
        }
      }
      const createdNodes: Node[] = [];
      for (let j = 0; j < segLeaves.length; j += 1) {
        const { index, leaf } = segLeaves[j];
        pushLeaf(
          createdNodes,
          leaf,
          [...path, index],
          j > 0 ? segLeaves[j - 1].leaf : undefined,
          index === lastNonEmptyIdx
        );
      }
      reconcileSlice(segDom, createdNodes, nextEl);
    }
    return true;
  };

const resolveCaretPointFromCoordsRich: DomRichFeaturesModule['resolveCaretPointFromCoordsRich'] =
  (ctx, x, y) => {
    const {
      doc,
      editable,
      editor,
      findFirstLeafPath,
      findLastLeafPoint,
      fromDOMPoint,
      getBlock,
      getSelectionHintIdx,
      inEditable,
      isCodeBlockType,
      isVoidBlock,
      root,
      slotView,
    } = ctx;
    const docAny = doc as unknown as {
      caretPositionFromPoint?: (
        cx: number,
        cy: number
      ) => { readonly offset: number; readonly offsetNode: Node } | null;
      caretRangeFromPoint?: (cx: number, cy: number) => Range | null;
    };
    const blockCount = editor.read.blockCount(root);
    let blockAtYIdx = -1;
    let blockAtYEl: HTMLElement | null = null;
    for (let i = 0; i < blockCount; i += 1) {
      const bEl = slotView.getBlockElement(i);
      if (!bEl || !bEl.isConnected) continue;
      const bRect = bEl.getBoundingClientRect();
      if (bRect.height <= 0 && bRect.width <= 0) continue;
      if (y >= bRect.top - 2 && y <= bRect.bottom + 2) {
        blockAtYIdx = i;
        blockAtYEl = bEl;
        break;
      }
    }
    if (blockAtYEl && blockAtYIdx >= 0) {
      const blockNode = getBlock(blockAtYIdx);
      if (blockNode && isElementNode(blockNode) && !isVoidBlock(blockNode)) {
        const codeSnap = resolveCodeBlockLineClickPoint({
          blockIdx: blockAtYIdx,
          blockNode,
          doc,
          getBlock,
          isCodeBlockType,
          slotView,
          x,
          y,
        });
        if (codeSnap) return codeSnap;
        const lastPt = findLastLeafPoint(blockNode, [blockAtYIdx]);
        const lastDom = toDOMPoint(slotView, lastPt, null, getBlock);
        if (lastDom) {
          try {
            const endRange = doc.createRange();
            endRange.setStart(lastDom[0], lastDom[1]);
            endRange.collapse(true);
            const endRect =
              endRange.getClientRects()[0] ?? endRange.getBoundingClientRect();
            if (
              endRect &&
              (endRect.height > 0 || endRect.width > 0) &&
              y >= endRect.top - 4 &&
              y <= endRect.bottom + 4 &&
              x >= endRect.right + 1
            ) {
              return lastPt;
            }
          } catch {
            // Fall through to caretRangeFromPoint.
          }
        }
      }
    }
    let domNode: Node | null = null;
    let domOff = 0;
    if (typeof docAny.caretRangeFromPoint === 'function') {
      const r = docAny.caretRangeFromPoint(x, y);
      if (r) {
        domNode = r.startContainer;
        domOff = r.startOffset;
      }
    } else if (typeof docAny.caretPositionFromPoint === 'function') {
      const p = docAny.caretPositionFromPoint(x, y);
      if (p) {
        domNode = p.offsetNode;
        domOff = p.offset;
      }
    }
    if (domNode && inEditable(domNode)) {
      const resolved = fromDOMPoint(
        editable,
        getBlock,
        domNode,
        domOff,
        getSelectionHintIdx()
      );
      if (resolved) return resolved;
    }
    if (blockAtYIdx >= 0) {
      const blockNode = getBlock(blockAtYIdx);
      if (blockNode && isElementNode(blockNode)) {
        return findLastLeafPoint(blockNode, [blockAtYIdx]);
      }
    }
    if (blockCount > 0) {
      const firstEl = slotView.getBlockElement(0);
      const firstRect = firstEl?.getBoundingClientRect();
      if (firstRect && y < firstRect.top) {
        const firstBlock = getBlock(0);
        if (firstBlock && isElementNode(firstBlock)) {
          return {
            offset: 0,
            path: findFirstLeafPath(firstBlock.children, [0]),
          };
        }
      }
      const lastBlock = getBlock(blockCount - 1);
      if (lastBlock && isElementNode(lastBlock)) {
        return findLastLeafPoint(lastBlock, [blockCount - 1]);
      }
    }
    return null;
  };

const insertDroppedRichPayload: DomRichFeaturesModule['insertDroppedRichPayload'] =
  (ctx, dt, html, text, dropPt) => {
    const uriListRaw = dt.getData('text/uri-list') ?? '';
    const uriListUrl =
      uriListRaw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0 && !line.startsWith('#')) ?? '';
    const droppedUrl =
      ctx.extractSingleUrlMatchingHtml(html, text) ??
      (uriListUrl && /^https?:\/\/\S+$/i.test(uriListUrl) ? uriListUrl : null);
    if (droppedUrl && ctx.runInputRules(dropPt, 'paste', droppedUrl)) {
      ctx.editable.focus({ preventScroll: true });
      ctx.syncSelectionToDOM();
      return true;
    }
    if (html && ctx.editorSupportsRichHtml() && /<[a-z!/]/i.test(html)) {
      const boundSession = ctx.editor.getSession();
      const boundEpoch = boundSession.epoch;
      const boundDocVersion = ctx.editor.read.docVersion();
      const collapsedSel: TextSelection = {
        anchor: ctx.withRoot(dropPt),
        focus: ctx.withRoot(dropPt),
        kind: 'text',
        ...(ctx.root !== undefined ? { root: ctx.root } : {}),
      };
      void import('./clipboard-rich').then((mod) => {
        mod.applyRichHtmlPasteInPlace({
          boundDocVersion,
          boundEpoch,
          boundSelection: collapsedSel,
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
          editor: ctx.editor,
          fallbackPoint: dropPt,
          html,
          isCancelled: () => ctx.isDestroyed() || ctx.isReadOnly(),
          root: ctx.root,
        });
        ctx.syncSelectionToDOM();
      });
      return true;
    }
    return false;
  };

const WORD_CHAR_RE_RICH = /[\p{L}\p{N}_]/u;

function findWordBoundaryOffsetRich(
  text: string,
  offset: number,
  forward: boolean
): number {
  let i = Math.max(0, Math.min(offset, text.length));
  const step = forward ? 1 : -1;
  const charAt = (pos: number) => text[forward ? pos : pos - 1];
  const inBounds = (pos: number) => (forward ? pos < text.length : pos > 0);
  while (inBounds(i) && /\s/.test(charAt(i))) i += step;
  if (inBounds(i)) {
    const isWord = WORD_CHAR_RE_RICH.test(charAt(i));
    while (
      inBounds(i) &&
      (isWord
        ? WORD_CHAR_RE_RICH.test(charAt(i))
        : !/\s/.test(charAt(i)) && !WORD_CHAR_RE_RICH.test(charAt(i)))
    ) {
      i += step;
    }
  }
  return i;
}

const probeDomLineStartForBackwardDelete: DomRichFeaturesModule['probeDomLineStartForBackwardDelete'] =
  (ctx, pt, blockPath, softLineStartInLeaf) => {
    const domSel = ctx.getDomSel();
    if (
      !domSel?.anchorNode ||
      !domSel.focusNode ||
      !ctx.inEditable(domSel.focusNode) ||
      ctx.isForeign(domSel.focusNode)
    ) {
      return null;
    }
    const origAnchorNode = domSel.anchorNode;
    const origAnchorOffset = domSel.anchorOffset;
    const origFocusNode = domSel.focusNode;
    const origFocusOffset = domSel.focusOffset;
    let modified = false;
    let lineStartPt: Point | null = null;
    ctx.ps.suppressSelectionSync = true;
    try {
      modified = modifyDOMSelection(domSel, 'move', 'backward', 'lineboundary');
      if (
        modified &&
        domSel.focusNode &&
        ctx.inEditable(domSel.focusNode) &&
        !ctx.isForeign(domSel.focusNode)
      ) {
        const cand = ctx.fromDOMPoint(
          ctx.editable,
          ctx.getBlock,
          domSel.focusNode,
          domSel.focusOffset,
          pt.path[0]
        );
        if (
          cand &&
          ctx.isPathInsidePrefix(cand.path, blockPath) &&
          ctx.comparePoints(cand, pt) < 0
        ) {
          lineStartPt =
            pathEquals(cand.path, pt.path) && cand.offset < softLineStartInLeaf
              ? { offset: softLineStartInLeaf, path: pt.path }
              : cand;
        }
      }
    } catch {
      // Fall through to model-level line boundary resolution.
    } finally {
      try {
        if (
          modified &&
          origAnchorNode.isConnected &&
          origFocusNode.isConnected
        ) {
          writeDOMSelectionPoints(
            domSel,
            origAnchorNode,
            origAnchorOffset,
            origFocusNode,
            origFocusOffset,
            { doc: ctx.doc }
          );
        }
      } catch {
        // Ignore selection restore failures on detached nodes.
      }
      ctx.ps.suppressSelectionSync = false;
    }
    return lineStartPt;
  };

const handleWordAndParagraphArrowKeyDown: DomRichFeaturesModule['handleWordAndParagraphArrowKeyDown'] =
  (ctx, event, isApple) => {
    const isHoriz =
      !event.metaKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      ((isApple && event.altKey && !event.ctrlKey) ||
        (event.ctrlKey && !event.altKey));
    const isVert =
      isApple &&
      event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown');
    if (!isHoriz && !isVert) return false;
    const sel = ctx.getActiveSelection();
    if (!sel) return false;
    const isForward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const isCollapsed =
      pathEquals(sel.anchor.path, sel.focus.path) &&
      sel.anchor.offset === sel.focus.offset;
    const basePt =
      !event.shiftKey && !isCollapsed
        ? isForward
          ? ctx.comparePoints(sel.anchor, sel.focus) >= 0
            ? sel.anchor
            : sel.focus
          : ctx.comparePoints(sel.anchor, sel.focus) <= 0
            ? sel.anchor
            : sel.focus
        : sel.focus;
    const blockPath = ctx.resolveBlockPathForPoint(basePt);
    const blockNode = ctx.readNode(blockPath);
    if (!blockNode || !isElementNode(blockNode)) return false;

    let nextFocus: Point | null = null;
    if (isHoriz) {
      const leaves: Array<{
        readonly end: number;
        readonly path: Path;
        readonly start: number;
        readonly text: string;
      }> = [];
      let fullText = '';
      let curLeafEntry: (typeof leaves)[number] | undefined;
      const stack: Array<{
        readonly children: readonly Descendant[];
        idx: number;
      }> = [];
      let curChildren: readonly Descendant[] = blockNode.children;
      const curPath: number[] = [...blockPath];
      let curIdx = 0;
      for (;;) {
        if (curIdx < curChildren.length) {
          const childIdx = curIdx;
          curIdx += 1;
          const child = curChildren[childIdx];
          if (isTextNode(child)) {
            const start = fullText.length;
            fullText += child.text;
            const entry = {
              end: fullText.length,
              path: [...curPath, childIdx],
              start,
              text: child.text,
            };
            leaves.push(entry);
            if (!curLeafEntry && pathEquals(entry.path, basePt.path)) {
              curLeafEntry = entry;
            }
          } else if (isElementNode(child) && child.children.length > 0) {
            stack.push({ children: curChildren, idx: curIdx });
            curChildren = child.children;
            curPath.push(childIdx);
            curIdx = 0;
          }
        } else {
          const frame = stack.pop();
          if (!frame) break;
          curChildren = frame.children;
          curPath.pop();
          curIdx = frame.idx;
        }
      }
      if (curLeafEntry) {
        const globalOff = curLeafEntry.start + basePt.offset;
        const atBlockEdge = isForward
          ? globalOff >= fullText.length
          : globalOff <= 0;
        if (!atBlockEdge) {
          const targetOff = findWordBoundaryOffsetRich(
            fullText,
            globalOff,
            isForward
          );
          for (let i = 0; i < leaves.length; i += 1) {
            const entry = leaves[i];
            if (targetOff < entry.start || targetOff > entry.end) continue;
            if (
              isForward &&
              targetOff === entry.start &&
              i > 0 &&
              leaves[i - 1].end === targetOff
            ) {
              nextFocus = {
                offset: leaves[i - 1].text.length,
                path: leaves[i - 1].path,
              };
            } else if (
              !isForward &&
              targetOff === entry.end &&
              i + 1 < leaves.length &&
              leaves[i + 1].start === targetOff &&
              leaves[i + 1].text.length > 0
            ) {
              nextFocus = { offset: 0, path: leaves[i + 1].path };
            } else {
              nextFocus = { offset: targetOff - entry.start, path: entry.path };
            }
            break;
          }
        } else if (!ctx.isSetRoot()) {
          const adjIdx = (basePt.path[0] ?? 0) + (isForward ? 1 : -1);
          const adjBlock = adjIdx >= 0 ? ctx.getBlock(adjIdx) : null;
          if (!ctx.findEnclosingTableCellPath(basePt.path) && adjBlock) {
            nextFocus = isForward
              ? {
                  offset: 0,
                  path: isElementNode(adjBlock)
                    ? ctx.findFirstLeafPath(adjBlock.children, [adjIdx])
                    : [adjIdx],
                }
              : ctx.findLastLeafPoint(adjBlock, [adjIdx]);
          }
        }
      }
    } else {
      const edgePt: Point = isForward
        ? ctx.findLastLeafPoint(blockNode, blockPath)
        : {
            offset: 0,
            path: ctx.findFirstLeafPath(blockNode.children, blockPath),
          };
      if (ctx.comparePoints(basePt, edgePt) !== 0) {
        nextFocus = edgePt;
      } else if (!ctx.isSetRoot()) {
        const adjIdx = (basePt.path[0] ?? 0) + (isForward ? 1 : -1);
        const adjBlock = adjIdx >= 0 ? ctx.getBlock(adjIdx) : null;
        if (!ctx.findEnclosingTableCellPath(basePt.path) && adjBlock) {
          nextFocus = isForward
            ? ctx.findLastLeafPoint(adjBlock, [adjIdx])
            : {
                offset: 0,
                path: isElementNode(adjBlock)
                  ? ctx.findFirstLeafPath(adjBlock.children, [adjIdx])
                  : [adjIdx],
              };
        }
      }
    }
    // native-override: apply rich word or paragraph arrow navigation through model selection
    event.preventDefault();
    if (nextFocus) {
      const resolvedNext = nextFocus;
      const nextAnchor = event.shiftKey ? sel.anchor : resolvedNext;
      ctx.editor.tx(
        (tx) => {
          tx.setSelection({
            anchor: ctx.withRoot(nextAnchor),
            focus: ctx.withRoot(resolvedNext),
            kind: 'text',
            ...(ctx.root !== undefined ? { root: ctx.root } : {}),
          });
        },
        { origin: 'dom:selection', save: false }
      );
      ctx.syncSelectionToDOM(undefined, true);
      ctx.scheduleCaretReveal();
    }
    return true;
  };

const createPasteTaggedEditor: DomRichFeaturesModule['createPasteTaggedEditor'] =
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

const handleRichHtmlPasteAsync: DomRichFeaturesModule['handleRichHtmlPasteAsync'] =
  (ctx, html, text, commitPlainTextPaste, captured) => {
    const hasPlateDescriptorHtml =
      /src\s*=\s*["']?blob:/i.test(html) ||
      html.includes('data-editor-html-') ||
      html.includes('data-schema-') ||
      html.includes('class="editor-image"') ||
      html.includes('class="editor-media-embed"');
    if (
      !captured &&
      hasPlateDescriptorHtml &&
      applyParsedHtmlSlice(ctx, html)
    ) {
      return;
    }
    const boundSession = captured?.boundSession ?? ctx.editor.getSession();
    const boundEpoch =
      captured?.boundEpoch ??
      (boundSession as { readonly epoch: number }).epoch;
    const boundDocVersion =
      captured?.boundDocVersion ?? ctx.editor.read.docVersion();
    const boundSelection =
      captured !== undefined
        ? captured.boundSelection
        : ctx.getActiveSelection();
    const fallbackPoint = captured?.fallbackPoint ??
      ctx.getActiveTextPoint() ?? { offset: 0, path: [0, 0] };
    const pasteEditor = createPasteTaggedEditor(ctx.editor, ctx.ORIGIN_PASTE);
    void import('./clipboard-rich').then((mod) => {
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
      const res = mod.applyRichHtmlPasteInPlace({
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
    });
  };

const isNonInclusiveMarkRich = (editor: Editor, markKey: string): boolean => {
  const schema = editor.kit.schema as CompiledSchema & {
    readonly property?: (
      arg: string | { readonly key: string; readonly placement?: string }
    ) => { readonly lifecycle?: { readonly inclusive?: boolean } } | undefined;
  };
  if (
    schema.property?.({ key: markKey, placement: 'text' })?.lifecycle
      ?.inclusive === false
  ) {
    return true;
  }
  if (schema.property?.(markKey)?.lifecycle?.inclusive === false) return true;
  for (const entry of editor.kit.pluginsOrdered) {
    const spec = entry.handle.spec as unknown as Record<string, unknown>;
    const markSpec = (
      spec.schema as
        | {
            readonly mark?: {
              readonly inclusive?: boolean;
              readonly key?: string;
              readonly lifecycle?: { readonly inclusive?: boolean };
            };
          }
        | undefined
    )?.mark;
    if (!markSpec) continue;
    const mKey = markSpec.key ?? entry.handle.key;
    if (
      mKey === markKey &&
      (markSpec.inclusive === false || markSpec.lifecycle?.inclusive === false)
    ) {
      return true;
    }
  }
  return false;
};

const getStrippedMarksAtLeafEnd: DomRichFeaturesModule['getStrippedMarksAtLeafEnd'] =
  (editor, leaf) => {
    let hadNonInclusive = false;
    const keptMarks: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(leaf)) {
      if (k === 'text' || v === undefined || v === false) continue;
      if (isNonInclusiveMarkRich(editor, k)) hadNonInclusive = true;
      else keptMarks[k] = v;
    }
    return { hadNonInclusive, keptMarks };
  };

const sameTextLeafMarksRich = (a: TextNode, b: TextNode): boolean => {
  const keysA = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined && a[k] !== false
  );
  const keysB = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined && b[k] !== false
  );
  return (
    keysA.length === keysB.length && keysA.every((k) => Object.is(a[k], b[k]))
  );
};

const insertNonInclusiveLeafEndSplit: DomRichFeaturesModule['insertNonInclusiveLeafEndSplit'] =
  (tx, editor, pt, text, root, commitCollapsedSelection) => {
    const leaf = getNodeAtDoc(tx.getValue(), pt.path, root);
    if (
      !leaf ||
      !isTextNode(leaf) ||
      leaf.text.length === 0 ||
      pt.offset !== leaf.text.length
    ) {
      return null;
    }
    const { hadNonInclusive, keptMarks } = getStrippedMarksAtLeafEnd(
      editor,
      leaf
    );
    if (!hadNonInclusive) return null;
    const parentPath = pt.path.slice(0, -1);
    const leafIdx = pt.path.at(-1) ?? 0;
    const nextLeafPath = [...parentPath, leafIdx + 1];
    const nextSib = getNodeAtDoc(tx.getValue(), nextLeafPath, root);
    const probeLeaf = { ...keptMarks, text: '' } as unknown as TextNode;
    if (
      nextSib &&
      isTextNode(nextSib) &&
      sameTextLeafMarksRich(nextSib, probeLeaf)
    ) {
      tx.insertText(nextLeafPath, 0, text, root);
    } else {
      tx.insertNodes(parentPath, leafIdx + 1, [{ ...keptMarks, text }], root);
    }
    const caretAfter: Point = { offset: text.length, path: nextLeafPath };
    commitCollapsedSelection(tx, caretAfter);
    return caretAfter;
  };

const handleRichCharDeleteBoundary: DomRichFeaturesModule['handleRichCharDeleteBoundary'] =
  (ctx, { forward, origin, parentNode, parentPath, pt }) => {
    const {
      codePointStep,
      commitCollapsedSelection,
      commitObjectNodeSelection,
      deleteTextTx,
      deleteVoidPaths,
      editor,
      findFirstLeafPath,
      findLastLeafPoint,
      hasHiddenCoverageBoundary,
      isInlineTypeName,
      isIsolatingBlock,
      isObjectBlock,
      isReadOnlyElement,
      isSchemaInline,
      isTableCellNode,
      isTableGridNode,
      isTableRowNode,
      isVoidBlock,
      readNode,
      removeInlineAndMergeSiblings,
      root,
      runTx,
      syncSelectionToDOM,
    } = ctx;
    const leafIdx = pt.path.at(-1) ?? 0;
    const leaf = readNode(pt.path);
    const step = forward ? 1 : -1;
    if (
      parentNode &&
      isInlineTypeName(parentNode.type, isSchemaInline) &&
      !isReadOnlyElement(parentNode) &&
      parentNode.children.length === 1 &&
      leaf &&
      isTextNode(leaf) &&
      leaf.text.length === 0 &&
      pt.offset === 0 &&
      parentPath.length >= 2
    ) {
      const enclosingPath = parentPath.slice(0, -1);
      const inlineIdx = parentPath.at(-1) ?? 0;
      runTx((tx: Transaction) => {
        commitCollapsedSelection(
          tx,
          removeInlineAndMergeSiblings(tx, enclosingPath, inlineIdx, {
            offset: 0,
            path: [...enclosingPath, inlineIdx],
          })
        );
      }, origin);
      syncSelectionToDOM();
      return { blockPath: parentPath, handled: true };
    }

    const deleteFromSiblings = (
      containerPath: Path,
      containerNode: ElementNode,
      fromIdx: number,
      removeEmptyInline: boolean
    ): boolean => {
      for (
        let sibIdx = fromIdx;
        forward ? sibIdx < containerNode.children.length : sibIdx >= 0;
        sibIdx += step
      ) {
        const sibPath = [...containerPath, sibIdx];
        const sib = containerNode.children[sibIdx];
        if (!sib) continue;
        if (isElementNode(sib) && isObjectBlock(sib)) {
          editor.tx(
            (tx: Transaction) => {
              commitObjectNodeSelection(tx, sibPath);
            },
            { origin, save: false }
          );
          syncSelectionToDOM();
          return true;
        }
        if (isElementNode(sib) && isVoidBlock(sib)) {
          deleteVoidPaths([sibPath], forward, origin);
          return true;
        }
        if (
          isElementNode(sib) &&
          isInlineTypeName(sib.type, isSchemaInline) &&
          isReadOnlyElement(sib)
        ) {
          runTx((tx: Transaction) => {
            commitCollapsedSelection(
              tx,
              removeInlineAndMergeSiblings(
                tx,
                containerPath,
                sibIdx,
                forward ? pt : { offset: 0, path: [...containerPath, sibIdx] }
              )
            );
          }, origin);
          syncSelectionToDOM();
          return true;
        }
        const targetPath = isTextNode(sib)
          ? sibPath
          : isElementNode(sib) && isInlineTypeName(sib.type, isSchemaInline)
            ? forward
              ? findFirstLeafPath(sib.children, sibPath)
              : findLastLeafPoint(sib, sibPath).path
            : null;
        if (!targetPath) return true;
        const targetLeaf = isTextNode(sib) ? sib : readNode(targetPath);
        if (
          targetLeaf &&
          isTextNode(targetLeaf) &&
          targetLeaf.text.length > 0
        ) {
          const delLen = codePointStep(
            targetLeaf.text,
            forward ? 0 : targetLeaf.text.length,
            forward
          );
          const delOff = forward ? 0 : targetLeaf.text.length - delLen;
          deleteTextTx(
            targetPath,
            delOff,
            delLen,
            forward ? pt : { offset: delOff, path: targetPath },
            origin,
            true
          );
          return true;
        }
        if (removeEmptyInline && isElementNode(sib)) {
          runTx((tx: Transaction) => {
            tx.removeNodes(containerPath, sibIdx, 1, root);
            commitCollapsedSelection(
              tx,
              forward ? pt : { offset: 0, path: [...containerPath, sibIdx] }
            );
          }, origin);
          return true;
        }
      }
      return false;
    };

    if (
      parentNode &&
      deleteFromSiblings(parentPath, parentNode, leafIdx + step, true)
    ) {
      return { blockPath: parentPath, handled: true };
    }

    let blockPath = parentPath;
    if (parentNode && isInlineTypeName(parentNode.type, isSchemaInline)) {
      const enclosingPath = parentPath.slice(0, -1);
      const enclosingBlock = readNode(enclosingPath);
      if (
        enclosingBlock &&
        isElementNode(enclosingBlock) &&
        deleteFromSiblings(
          enclosingPath,
          enclosingBlock,
          (parentPath.at(-1) ?? 0) + step,
          false
        )
      ) {
        return { blockPath: enclosingPath, handled: true };
      }
      blockPath = enclosingPath;
    }

    const startBlockNode = readNode(blockPath);
    if (isTableCellNode(startBlockNode)) return { blockPath, handled: true };
    if (isObjectBlock(startBlockNode)) {
      if (!forward) {
        editor.tx(
          (tx: Transaction) => {
            commitObjectNodeSelection(tx, blockPath);
          },
          { origin, save: false }
        );
        syncSelectionToDOM();
      }
      return { blockPath, handled: true };
    }
    if (!forward) {
      if (
        startBlockNode &&
        isElementNode(startBlockNode) &&
        (startBlockNode.type === 'heading' ||
          /^h[1-6]$/.test(startBlockNode.type) ||
          startBlockNode.type === 'blockquote' ||
          startBlockNode.type === 'callout' ||
          startBlockNode.type === 'todo' ||
          startBlockNode.type === 'check_list_item' ||
          Boolean(startBlockNode.listStyleType))
      ) {
        runTx((tx: Transaction) => {
          tx.setNodeProps(
            blockPath,
            {
              ...(startBlockNode.checked !== undefined
                ? { checked: undefined }
                : {}),
              ...(startBlockNode.level !== undefined
                ? { level: undefined }
                : {}),
              ...(startBlockNode.listStyleType !== undefined
                ? { listStyleType: undefined }
                : {}),
              type: 'paragraph',
            },
            root
          );
          commitCollapsedSelection(tx, pt);
        }, 'input:resetBlock');
        return { blockPath, handled: true };
      }
      while (blockPath.length > 1 && (blockPath.at(-1) ?? 0) === 0) {
        const upPath = blockPath.slice(0, -1);
        const upNode = readNode(upPath);
        if (
          isTableCellNode(upNode) ||
          isTableRowNode(upNode) ||
          isTableGridNode(upNode) ||
          isIsolatingBlock(upNode) ||
          hasHiddenCoverageBoundary(upPath)
        ) {
          return { blockPath, handled: true };
        }
        blockPath = upPath;
      }
    } else {
      while (blockPath.length > 1) {
        const upPath = blockPath.slice(0, -1);
        const upNode = readNode(upPath);
        if (!upNode || !isElementNode(upNode)) break;
        if ((blockPath.at(-1) ?? 0) < upNode.children.length - 1) break;
        if (
          isTableCellNode(upNode) ||
          isTableRowNode(upNode) ||
          isTableGridNode(upNode) ||
          isIsolatingBlock(upNode) ||
          hasHiddenCoverageBoundary(upPath)
        ) {
          return { blockPath, handled: true };
        }
        blockPath = upPath;
      }
    }
    return { blockPath, handled: false };
  };

const handleRichSelectionChangePre: DomRichFeaturesModule['handleRichSelectionChangePre'] =
  (ctx, rawEvent, domSel) => {
    const {
      applyClampedSelection,
      editable,
      editor,
      getMemberEdgePoint,
      inEditable,
      isSetRoot,
      ps,
      root,
      setCachedDomSel,
    } = ctx;
    if (
      ps.pendingKeyNavClamp !== null &&
      !ps.pointerDownInDoc &&
      isSetRoot() &&
      domSel?.anchorNode &&
      domSel.focusNode &&
      (!inEditable(domSel.anchorNode) || !inEditable(domSel.focusNode))
    ) {
      const clamp = ps.pendingKeyNavClamp;
      ps.pendingKeyNavClamp = null;
      const targetNode = inEditable(domSel.focusNode)
        ? domSel.anchorNode
        : domSel.focusNode;
      const movedBefore = Boolean(
        editable.compareDocumentPosition(targetNode) & 2
      );
      const edgePt = getMemberEdgePoint(clamp.memberIdx, !movedBefore);
      if (edgePt) {
        applyClampedSelection(clamp.shiftKey ? clamp.anchor : edgePt, edgePt);
      }
      return true;
    }
    if (editable.hasAttribute('data-editor-marquee-active')) {
      ps.sawMarqueeDuringPointer = true;
      const rawMarqueeSel = editor.read.selection();
      if (rawMarqueeSel && rawMarqueeSel.kind !== 'text') {
        const rawSelRoot = (rawMarqueeSel as { readonly root?: string }).root;
        if (
          (rawSelRoot === 'main' ? undefined : rawSelRoot) === root &&
          domSel
        ) {
          ps.suppressSelectionSync = true;
          try {
            clearDOMSelection(domSel);
            setCachedDomSel(null, 0, null, 0);
          } finally {
            ps.suppressSelectionSync = false;
          }
        }
      }
      return true;
    }
    const rawSelNow = editor.read.selection();
    if (
      rawSelNow &&
      rawSelNow.kind !== 'text' &&
      rawEvent?.isTrusted !== false &&
      ((!ps.pointerDownInEditable &&
        !ps.touchPointerDownInEditable &&
        !ps.pointerUpSelectionSync) ||
        ps.pointerDownSelectedObject) &&
      (domSel?.isCollapsed ||
        ps.pointerDownSelectedObject ||
        (rawSelNow.kind === 'grid' && !ps.pointerDownInDoc))
    ) {
      const rawSelRoot = (rawSelNow as { readonly root?: string }).root;
      if ((rawSelRoot === 'main' ? undefined : rawSelRoot) === root && domSel) {
        ps.suppressSelectionSync = true;
        try {
          clearDOMSelection(domSel);
          setCachedDomSel(null, 0, null, 0);
        } finally {
          ps.suppressSelectionSync = false;
        }
        return true;
      }
    }
    return false;
  };

const trackCompositionCommit: DomRichFeaturesModule['trackCompositionCommit'] =
  (ctx, commit, compSelection) => {
    const {
      compLease,
      findFirstLeafPath,
      findLastLeafPoint,
      mapPoint,
      readPointRoot,
      root,
      slotView,
      withRoot,
    } = ctx;
    const isRemoteCommit =
      commit.meta.origin === 'remote' ||
      commit.meta.origin === 'sync:remote' ||
      commit.tags.includes('remote');
    const extractMatchingSetSelection = (
      next: Selection | null
    ): TextSelection | null => {
      if (!next || next.kind !== 'text') return null;
      const selRoot = next.root === 'main' ? undefined : next.root;
      const rawAnchorRoot = readPointRoot(next.anchor);
      const anchorRoot =
        selRoot ?? (rawAnchorRoot === 'main' ? undefined : rawAnchorRoot);
      if (anchorRoot !== root) return null;
      return {
        anchor: {
          offset: next.anchor.offset,
          path: [...next.anchor.path],
          ...(root !== undefined ? { root } : {}),
        },
        focus: {
          offset: next.focus.offset,
          path: [...next.focus.path],
          ...(root !== undefined ? { root } : {}),
        },
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      };
    };
    let nextSel: TextSelection | null = compSelection;
    for (let stepIdx = 0; stepIdx < commit.steps.length; stepIdx += 1) {
      const step = commit.steps[stepIdx];
      if (step.kind === 'setSelection') {
        if (!isRemoteCommit) {
          const explicit = extractMatchingSetSelection(step.next);
          if (explicit) nextSel = explicit;
        }
        continue;
      }
      if (!nextSel) break;
      const nextAnchor: Point | null = mapPoint(
        nextSel.anchor,
        step,
        nextSel.root
      );
      const nextFocus: Point | null = mapPoint(
        nextSel.focus,
        step,
        nextSel.root
      );
      if (!nextAnchor || !nextFocus) {
        const surviving: Point | null = nextAnchor ?? nextFocus;
        if (surviving) {
          nextSel = {
            anchor: withRoot(surviving),
            focus: withRoot(surviving),
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          };
          continue;
        }
        const relocated = relocateCompositionSelection(
          commit,
          nextSel,
          root,
          findFirstLeafPath,
          findLastLeafPoint
        );
        nextSel = relocated
          ? {
              anchor: withRoot(relocated),
              focus: withRoot(relocated),
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            }
          : null;
        if (!isRemoteCommit) {
          for (let j = stepIdx + 1; j < commit.steps.length; j += 1) {
            const later = commit.steps[j];
            if (later.kind === 'setSelection') {
              const explicit = extractMatchingSetSelection(later.next);
              if (explicit) nextSel = explicit;
            }
          }
        }
        break;
      }
      nextSel = { ...nextSel, anchor: nextAnchor, focus: nextFocus };
    }
    if (nextSel) {
      const nextBlockIdx = nextSel.anchor.path[0] ?? 0;
      if (nextBlockIdx !== compLease.blockIndex) {
        slotView.unpinBlock?.(compLease.blockIndex, 'composition');
        compLease.blockIndex = nextBlockIdx;
        slotView.pinBlock?.(nextBlockIdx, 'composition');
      }
    }
    return nextSel;
  };

const fromDOMPointRich: DomRichFeaturesModule['fromDOMPointRich'] = (
  editable,
  getBlock,
  node,
  offset,
  hintIdx,
  h
) => {
  const {
    ATTR_NODE,
    ATTR_WIDGET_CONTENT,
    ATTR_WIDGET_KEY,
    ATTR_WIDGET_PORTAL,
    findEnclosingBlockEl,
    findFirstLeafPath,
    findLastLeafPoint,
    fromDOMPoint,
    getAttr,
    hasAttr,
    isElOrWidgetDom,
    isReparentedCellContent,
    isSelfHostWrapper,
  } = h;
  const decoratedPt = resolveDecoratedDOMPoint(editable, node, offset);
  if (decoratedPt) return decoratedPt;
  const blockEl = findEnclosingBlockEl(editable, node, hintIdx);
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
  const blockIdx = blockEl.__edBlockIdx;
  const blockNode = getBlock(blockIdx);
  if (!blockNode) return null;

  if (blockEl.__edTextNode && node === blockEl.__edTextNode) {
    const maxOff =
      isElementNode(blockNode) && isTextNode(blockNode.children[0])
        ? blockNode.children[0].text.length
        : blockEl.__edTextNode.data.length;
    return {
      offset: Math.max(0, Math.min(offset, maxOff)),
      path: [blockIdx, 0],
    };
  }

  const resolveElementChain = (
    startEl: HTMLElement | null
  ): { domEl: HTMLElement; model: Descendant; path: number[] } | null => {
    if (!startEl || !isElementNode(blockNode)) return null;
    const chain: HTMLElement[] = [];
    const blockContentContainer = getContentContainer(blockEl);
    const stopEl =
      blockContentContainer !== blockEl &&
      !hasAttr(blockContentContainer, ATTR_WIDGET_CONTENT)
        ? blockContentContainer
        : null;
    let cur: HTMLElement | null = startEl;
    while (cur && cur !== blockEl && cur !== stopEl) {
      const logicalParent: HTMLElement | null | undefined = (
        cur as { readonly __edLogicalParent?: HTMLElement | null }
      ).__edLogicalParent;
      if (logicalParent) {
        cur = logicalParent.contains(cur) ? logicalParent : cur.parentElement;
        continue;
      }
      if (
        getAttr(cur, ATTR_WIDGET_CONTENT) !== 'true' &&
        !hasAttr(cur, 'data-editor-content-slice') &&
        getAttr(cur, ATTR_WIDGET_PORTAL) !== 'true' &&
        isElOrWidgetDom(cur)
      ) {
        const enclosingWidget =
          cur.parentElement?.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`) ??
          null;
        const isTransparentSelf =
          isSelfHostWrapper(cur, blockEl) ||
          (enclosingWidget !== null &&
            enclosingWidget !== cur &&
            blockEl.contains(enclosingWidget) &&
            isSelfHostWrapper(cur, enclosingWidget));
        if (!isTransparentSelf) chain.push(cur);
      }
      cur = cur.parentElement;
    }
    chain.reverse();
    let curModel: Descendant = blockNode;
    let curDom: HTMLElement = blockEl;
    const resolvedPath: number[] = [blockIdx];
    for (const targetEl of chain) {
      if (!isElementNode(curModel)) return null;
      let ordinal = -1;
      let seen = 0;
      const scan = (parent: HTMLElement): boolean => {
        for (const ch of parent.children as unknown as Iterable<HTMLElement>) {
          if (
            hasAttr(ch, ATTR_WIDGET_PORTAL) ||
            hasAttr(ch, 'data-foreign-surface') ||
            hasAttr(ch, 'data-editor-root') ||
            hasAttr(ch, 'data-editor-decoration-widget') ||
            hasAttr(ch, 'data-editor-decoration-replace')
          ) {
            continue;
          }
          if (isReparentedCellContent(ch) || isSelfHostWrapper(ch, curDom)) {
            if (scan(ch)) return true;
            continue;
          }
          if (isElOrWidgetDom(ch)) {
            if (ch === targetEl) {
              ordinal = seen;
              return true;
            }
            seen += 1;
          } else if (scan(ch)) {
            return true;
          }
        }
        return false;
      };
      scan(getContentContainer(curDom));
      if (
        ordinal < 0 &&
        (hasAttr(curDom, ATTR_WIDGET_KEY) ||
          getAttr(curDom, 'data-editor-widget') === 'element')
      ) {
        for (const ch of curDom.children as unknown as Iterable<HTMLElement>) {
          if (getAttr(ch, ATTR_WIDGET_PORTAL) === 'true') {
            seen = 0;
            if (scan(ch)) break;
          }
        }
      }
      if (ordinal < 0) return null;
      let elemSeen = 0;
      let childIdx = -1;
      for (let i = 0; i < curModel.children.length; i += 1) {
        if (isElementNode(curModel.children[i])) {
          if (elemSeen === ordinal) {
            childIdx = i;
            break;
          }
          elemSeen += 1;
        }
      }
      if (childIdx < 0) return null;
      resolvedPath.push(childIdx);
      curModel = curModel.children[childIdx];
      curDom = targetEl;
    }
    return { domEl: curDom, model: curModel, path: resolvedPath };
  };

  const resolveTrailingTextAfterInline = (
    container: { domEl: HTMLElement; model: Descendant; path: number[] } | null,
    elemBefore: number
  ): Point | null => {
    if (!container || !isElementNode(container.model) || elemBefore <= 0) {
      return null;
    }
    let seen = 0;
    for (let i = 0; i < container.model.children.length; i += 1) {
      if (!isElementNode(container.model.children[i])) continue;
      if (seen === elemBefore - 1) {
        const nextChild = container.model.children[i + 1];
        return nextChild && isTextNode(nextChild)
          ? { offset: 0, path: [...container.path, i + 1] }
          : null;
      }
      seen += 1;
    }
    return null;
  };

  const countPrecedingInlineElements = (
    target: Node,
    contentRoot: HTMLElement
  ): number => {
    let direct: Node | null = target;
    while (direct && direct.parentNode !== contentRoot) {
      direct = direct.parentNode;
    }
    if (!direct) return 0;
    let count = 0;
    for (let sib = direct.previousSibling; sib; sib = sib.previousSibling) {
      if (sib.nodeType === 1 && isElOrWidgetDom(sib)) {
        count += 1;
      }
    }
    return count;
  };

  const covPt = resolveCoverageBoundaryDomPoint(
    editable,
    node,
    resolveElementChain,
    findFirstLeafPath
  );
  if (covPt) return covPt;

  if (node.nodeType === 3) {
    const container = resolveElementChain(node.parentElement);
    if (container && isElementNode(container.model)) {
      const contentRoot = getContentContainer(container.domEl);
      if (node.parentElement?.hasAttribute('data-editor-zero-width')) {
        const elemBefore = countPrecedingInlineElements(node, contentRoot);
        let seenElems = 0;
        const segLeafIndices: number[] = [];
        for (let i = 0; i < container.model.children.length; i += 1) {
          const ch = container.model.children[i];
          if (isElementNode(ch)) seenElems += 1;
          else if (seenElems === elemBefore) segLeafIndices.push(i);
        }
        if (segLeafIndices.length >= 1) {
          const modelChildren = container.model.children;
          const emptyIdx =
            segLeafIndices.length > 1
              ? segLeafIndices.find((leafIdx) => {
                  const ch = modelChildren[leafIdx];
                  return isTextNode(ch) && ch.text.length === 0;
                })
              : undefined;
          return {
            offset: 0,
            path: [...container.path, emptyIdx ?? segLeafIndices[0]],
          };
        }
      }
      const ownTextNodes = collectOwnLeafTextNodes(container.domEl).filter(
        (tn) => !tn.parentElement?.hasAttribute('data-editor-zero-width')
      );
      const idx = ownTextNodes.indexOf(node as globalThis.Text);
      if (idx !== -1) {
        let nonEmptyCount = 0;
        for (const ch of container.model.children) {
          if (isTextNode(ch) && ch.text.length > 0) nonEmptyCount += 1;
        }
        if (ownTextNodes.length !== nonEmptyCount && nonEmptyCount > 0) {
          let totalCharOffset = Math.max(0, offset);
          for (let i = 0; i < idx; i += 1) {
            totalCharOffset += ownTextNodes[i].data.length;
          }
          let rem = totalCharOffset;
          let lastLeafIdx = -1;
          let seenNonEmpty = 0;
          for (let i = 0; i < container.model.children.length; i += 1) {
            const ch = container.model.children[i];
            if (isTextNode(ch) && ch.text.length > 0) {
              seenNonEmpty += 1;
              lastLeafIdx = i;
              if (
                rem < ch.text.length ||
                (rem === ch.text.length &&
                  (offset > 0 || idx === 0 || seenNonEmpty === nonEmptyCount))
              ) {
                return { offset: rem, path: [...container.path, i] };
              }
              rem -= ch.text.length;
            }
          }
          if (lastLeafIdx >= 0) {
            const lastCh = container.model.children[lastLeafIdx];
            return {
              offset: isTextNode(lastCh) ? lastCh.text.length : 0,
              path: [...container.path, lastLeafIdx],
            };
          }
        }
        let leafSeen = 0;
        for (let i = 0; i < container.model.children.length; i += 1) {
          const ch = container.model.children[i];
          if (isTextNode(ch) && ch.text.length > 0) {
            if (leafSeen === idx) {
              return {
                offset: Math.max(0, Math.min(offset, ch.text.length)),
                path: [...container.path, i],
              };
            }
            leafSeen += 1;
          }
        }
        const afterInline = resolveTrailingTextAfterInline(
          container,
          countPrecedingInlineElements(node, contentRoot)
        );
        if (afterInline) return afterInline;
      }
    }
  }

  if (node.nodeType === 1) {
    const el = node as HTMLElement;
    const kids = el.childNodes;
    const recurse = (n: Node, off: number) =>
      fromDOMPoint(editable, getBlock, n, off, blockIdx);
    if (
      hasAttr(el, 'data-editor-zero-width') &&
      el.firstChild?.nodeType === 3
    ) {
      return recurse(
        el.firstChild,
        offset > 0 ? (el.firstChild as globalThis.Text).data.length : 0
      );
    }
    const resolveContainerBoundaryAfterInline = (
      childOffset: number
    ): Point | null => {
      let elemBefore = 0;
      const limit = Math.min(childOffset, kids.length);
      for (let i = 0; i < limit; i += 1) {
        const kid = kids[i];
        if (kid.nodeType === 1 && isElOrWidgetDom(kid)) {
          elemBefore += 1;
        }
      }
      if (elemBefore === 0) return null;
      const container =
        el === blockEl
          ? isElementNode(blockNode)
            ? { domEl: blockEl, model: blockNode, path: [blockIdx] }
            : null
          : resolveElementChain(el);
      return resolveTrailingTextAfterInline(container, elemBefore);
    };
    if (offset > 0 && kids.length > 0) {
      if (offset >= kids.length) {
        const last = el.lastChild;
        if (last?.nodeType === 3) {
          return recurse(last, (last as globalThis.Text).data.length);
        }
        if (last?.nodeType === 1 && (last as HTMLElement).tagName !== 'BR') {
          const lastEl = last as HTMLElement;
          if (
            hasAttr(lastEl, 'data-editor-zero-width') &&
            lastEl.firstChild?.nodeType === 3
          ) {
            return recurse(
              lastEl.firstChild,
              (lastEl.firstChild as globalThis.Text).data.length
            );
          }
          if (getAttr(lastEl, ATTR_NODE) === 'text' && lastEl.lastChild) {
            return recurse(lastEl, lastEl.childNodes.length);
          }
          if (hasAttr(lastEl, 'data-editor-dom-coverage-boundary')) {
            return recurse(last, 0);
          }
          if (isElOrWidgetDom(lastEl)) {
            const afterInline = resolveContainerBoundaryAfterInline(
              kids.length
            );
            if (afterInline) return afterInline;
          }
          const resolvedLast = resolveElementChain(lastEl);
          if (resolvedLast && isElementNode(resolvedLast.model)) {
            return findLastLeafPoint(resolvedLast.model, resolvedLast.path);
          }
          if (isElementNode(blockNode)) {
            return findLastLeafPoint(blockNode, [blockIdx]);
          }
        }
      } else {
        const at = kids[offset];
        if (at.nodeType === 3) return recurse(at, 0);
        const prev = kids[offset - 1];
        if (prev?.nodeType === 3) {
          return recurse(prev, (prev as globalThis.Text).data.length);
        }
        if (
          prev?.nodeType === 1 &&
          isElOrWidgetDom(prev) &&
          at.nodeType === 1 &&
          isElOrWidgetDom(at)
        ) {
          const betweenInlines = resolveContainerBoundaryAfterInline(offset);
          if (betweenInlines) return betweenInlines;
        }
        if (
          at.nodeType === 1 &&
          (at as HTMLElement).tagName !== 'BR' &&
          !hasAttr(at, 'data-foreign-surface') &&
          !hasAttr(at, 'data-editor-decoration-widget') &&
          !hasAttr(at, 'data-editor-decoration-replace')
        ) {
          return recurse(at, 0);
        }
      }
    }
    if (el !== blockEl) {
      const resolved = resolveElementChain(el);
      if (resolved && isElementNode(resolved.model)) {
        const afterInline = resolveTrailingTextAfterInline(
          resolved,
          countPrecedingInlineElements(el, getContentContainer(resolved.domEl))
        );
        if (afterInline) return afterInline;
        return {
          offset: 0,
          path: findFirstLeafPath(resolved.model.children, resolved.path),
        };
      }
    }
  }

  return {
    offset: 0,
    path: findFirstLeafPath(
      isElementNode(blockNode) ? blockNode.children : [blockNode],
      [blockIdx]
    ),
  };
};

const toDOMPointRich: DomRichFeaturesModule['toDOMPointRich'] = (
  blockEl,
  blockModel,
  relPath,
  offset,
  preferAfterBoundary,
  h
) => {
  const {
    ATTR_DECORATED_BLOCK,
    ATTR_LEAF_SLICE,
    collectDomTextSegments,
    collectTextNodesInSubtree,
    descendDomPath,
    getDirectEditorElements,
    hasAttr,
    resolveLeafTextNode,
    resolveTextHostPoint,
    walkTextNodesToOffset,
  } = h;
  const isDecoratedBlock = hasAttr(blockEl, ATTR_DECORATED_BLOCK);
  if (isDecoratedBlock) {
    const decoratedRoot = findDecoratedContentContainer(blockEl);
    const decoratedPt = decoratedRoot
      ? toDecoratedDOMPoint(decoratedRoot, relPath, offset, preferAfterBoundary)
      : null;
    if (decoratedPt) return decoratedPt;
  } else if (blockEl.querySelector(`[${ATTR_LEAF_SLICE}]`)) {
    const decoratedPt = toDecoratedDOMPoint(
      blockEl,
      relPath,
      offset,
      preferAfterBoundary
    );
    if (decoratedPt) return decoratedPt;
  }
  const descendedForDecorated = descendDomPath(
    blockEl,
    blockModel,
    relPath,
    true
  );
  let skipCrossSegmentFallbacks = false;
  if (descendedForDecorated && isElementNode(descendedForDecorated.model)) {
    const contentContainer = getContentContainer(descendedForDecorated.dom);
    const leafIdx = relPath.at(-1) ?? 0;
    const modelChildren = descendedForDecorated.model.children;
    const targetLeaf = modelChildren[leafIdx];

    const modelSegments: Array<
      Array<{ readonly idx: number; readonly len: number }>
    > = [[]];
    let targetSegIdx = -1;
    let targetPosInSeg = -1;
    for (let i = 0; i < modelChildren.length; i += 1) {
      const ch = modelChildren[i];
      if (isElementNode(ch)) {
        modelSegments.push([]);
      } else if (isTextNode(ch)) {
        const seg = modelSegments.at(-1);
        if (!seg) continue;
        if (i === leafIdx) {
          targetSegIdx = modelSegments.length - 1;
          targetPosInSeg = seg.length;
        }
        if (ch.text.length > 0) seg.push({ idx: i, len: ch.text.length });
      }
    }
    const targetModelSeg =
      targetSegIdx >= 0 ? modelSegments[targetSegIdx] : undefined;
    const isEmptyLeafAdjacentToInline = Boolean(
      targetLeaf &&
      isTextNode(targetLeaf) &&
      targetLeaf.text.length === 0 &&
      modelSegments.length > 1 &&
      targetModelSeg?.length === 0
    );
    const domSegments = collectDomTextSegments(contentContainer);
    const rawSegDom =
      targetSegIdx >= 0 && domSegments.length === modelSegments.length
        ? domSegments[targetSegIdx]
        : undefined;
    if (rawSegDom && rawSegDom.length > 0 && targetModelSeg) {
      if (
        targetLeaf &&
        isTextNode(targetLeaf) &&
        targetLeaf.text.length === 0
      ) {
        const zwTn = rawSegDom.find((tn: globalThis.Text) =>
          tn.parentElement?.hasAttribute('data-editor-zero-width')
        );
        if (zwTn) return [zwTn, zwTn.data.length];
      }
      const segDom = rawSegDom.filter(
        (tn: globalThis.Text) =>
          !tn.parentElement?.hasAttribute('data-editor-zero-width')
      );
      if (targetModelSeg.length > 0 && segDom.length > 0) {
        if (
          targetLeaf &&
          isTextNode(targetLeaf) &&
          targetLeaf.text.length > 0 &&
          segDom.length === targetModelSeg.length
        ) {
          const tn = segDom[targetPosInSeg];
          if (tn) return [tn, Math.max(0, Math.min(offset, tn.data.length))];
        }
        let targetCharOffset = 0;
        for (const entry of targetModelSeg) {
          if (entry.idx < leafIdx) targetCharOffset += entry.len;
          else if (entry.idx === leafIdx) {
            targetCharOffset += Math.max(0, Math.min(offset, entry.len));
            break;
          }
        }
        const hit = walkTextNodesToOffset(
          segDom,
          targetCharOffset,
          !preferAfterBoundary && (offset > 0 || targetPosInSeg === 0)
        );
        if (hit) return hit;
      }
    }

    if (isEmptyLeafAdjacentToInline) {
      skipCrossSegmentFallbacks = true;
    } else {
      const ownTextNodes = collectOwnLeafTextNodes(contentContainer).filter(
        (tn) => !tn.parentElement?.hasAttribute('data-editor-zero-width')
      );
      let nonEmptyLeafCount = 0;
      let targetCharOffset = 0;
      for (let i = 0; i < modelChildren.length; i += 1) {
        const ch = modelChildren[i];
        if (isTextNode(ch) && ch.text.length > 0) {
          if (i < leafIdx) targetCharOffset += ch.text.length;
          else if (i === leafIdx) {
            targetCharOffset += Math.min(offset, ch.text.length);
          }
          nonEmptyLeafCount += 1;
        }
      }
      if (
        ownTextNodes.length !== nonEmptyLeafCount &&
        ownTextNodes.length > 0 &&
        nonEmptyLeafCount > 0
      ) {
        const hit = walkTextNodesToOffset(
          ownTextNodes,
          targetCharOffset,
          !preferAfterBoundary && offset > 0
        );
        if (hit) return hit;
      }
    }
  }
  const leafIdx = relPath.at(-1) ?? 0;
  if (!skipCrossSegmentFallbacks) {
    const tn = resolveLeafTextNode(blockEl, relPath, blockModel);
    if (tn) return [tn, Math.min(offset, tn.data.length)];
    if (leafIdx > 0) {
      const prevTn = resolveLeafTextNode(
        blockEl,
        [...relPath.slice(0, -1), leafIdx - 1],
        blockModel
      );
      if (prevTn) return [prevTn, prevTn.data.length];
    }
  }
  const descended = descendDomPath(blockEl, blockModel, relPath, false);
  const finalContainer = getContentContainer(
    descended ? descended.dom : blockEl
  );
  if (descended && isElementNode(descended.model)) {
    const modelChildren = descended.model.children;
    let elemBefore = 0;
    let totalElems = 0;
    for (let i = 0; i < modelChildren.length; i += 1) {
      if (isElementNode(modelChildren[i])) {
        if (i < leafIdx) elemBefore += 1;
        totalElems += 1;
      }
    }
    if (totalElems > 0) {
      const direct = getDirectEditorElements(finalContainer);
      const directEls =
        direct.length > 0
          ? direct
          : collectDirectChildElements(finalContainer, descended.dom);
      const refElDom =
        elemBefore > 0 ? directEls[elemBefore - 1] : directEls[0];
      const elParent = refElDom?.parentNode ?? null;
      if (refElDom && elParent && finalContainer.contains(refElDom)) {
        const resolvedSib = resolveTextHostPoint(
          elemBefore > 0 ? refElDom.nextSibling : refElDom.previousSibling,
          offset
        );
        if (resolvedSib) return resolvedSib;
        const childIdx = Array.prototype.indexOf.call(
          elParent.childNodes,
          refElDom
        );
        if (childIdx >= 0) {
          return [elParent, elemBefore > 0 ? childIdx + 1 : childIdx];
        }
      }
    }
  }
  const directTextHost = finalContainer.querySelector<HTMLElement>(
    ':scope > [data-editor-node="text"]'
  );
  if (directTextHost) {
    const hit = resolveTextHostPoint(
      directTextHost,
      offset,
      true,
      finalContainer
    );
    if (hit) return hit;
  }
  const fallbackTexts: globalThis.Text[] = [];
  collectTextNodesInSubtree(finalContainer, fallbackTexts, true);
  if (fallbackTexts.length > 0) {
    const tn = offset === 0 ? fallbackTexts[0] : fallbackTexts.at(-1);
    if (tn) {
      if (
        tn.parentElement &&
        hasAttr(tn.parentElement, 'data-editor-zero-width') &&
        tn.data.length > 0
      ) {
        return [tn, 1];
      }
      return [tn, Math.max(0, Math.min(offset, tn.data.length))];
    }
  }
  const fallbackBr = finalContainer.querySelector('br');
  if (
    fallbackBr &&
    !fallbackBr.closest(
      '[data-editor-root], [data-foreign-surface], [data-editor-void="true"]'
    )
  ) {
    return [fallbackBr, 0];
  }
  return [finalContainer, offset === 0 ? 0 : finalContainer.childNodes.length];
};

const deleteRangeTxRich: DomRichFeaturesModule['deleteRangeTxRich'] = (
  ctx,
  sel,
  origin
) => {
  const {
    cleanupEmptiedLeaf,
    commitCollapsedSelection,
    comparePoints,
    deleteSelectionInTx,
    findFirstLeafPath,
    findLastLeafPoint,
    getDefaultParagraphType,
    isCrossCellSelection,
    isInlineTypeName,
    isReadOnlyElement,
    isSchemaInline,
    isTableGridNode,
    isVoidBlock,
    pathCompare,
    removeInlineAndMergeSiblings,
    root,
    runTx,
    setCachedDomSel,
    syncSelectionToDOM,
  } = ctx;
  const wasCrossCell = isCrossCellSelection(sel);
  runTx((tx: Transaction) => {
    const valBefore = tx.getValue();
    const rootNodesBefore = root
      ? valBefore.roots && Object.hasOwn(valBefore.roots, root)
        ? valBefore.roots[root]
        : []
      : valBefore.children;
    let wasWholeRoot = false;
    if (rootNodesBefore.length > 0) {
      const firstTop = rootNodesBefore[0];
      if (
        isElementNode(firstTop) &&
        !isVoidBlock(firstTop) &&
        !isTableGridNode(firstTop)
      ) {
        const [fromPt, toPt] =
          comparePoints(sel.anchor, sel.focus) <= 0
            ? [sel.anchor, sel.focus]
            : [sel.focus, sel.anchor];
        const firstPath = findFirstLeafPath(firstTop.children, [0]);
        const lastTopIdx = rootNodesBefore.length - 1;
        const lastPt = findLastLeafPoint(rootNodesBefore[lastTopIdx], [
          lastTopIdx,
        ]);
        if (
          pathCompare(fromPt.path, firstPath) === 0 &&
          fromPt.offset === 0 &&
          pathCompare(toPt.path, lastPt.path) === 0 &&
          toPt.offset >= lastPt.offset
        ) {
          wasWholeRoot = true;
        }
      }
    }
    let nextPt = deleteSelectionInTx(tx, sel);
    if (origin === 'clipboard:cut' || origin === 'input:deleteByCut') {
      const parentPath = nextPt.path.slice(0, -1);
      const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
      if (
        parentNode &&
        isElementNode(parentNode) &&
        isInlineTypeName(parentNode.type, isSchemaInline) &&
        !isVoidBlock(parentNode) &&
        !isReadOnlyElement(parentNode) &&
        parentPath.length >= 2 &&
        parentNode.children.every((c) => isTextNode(c) && c.text.length === 0)
      ) {
        nextPt = removeInlineAndMergeSiblings(
          tx,
          parentPath.slice(0, -1),
          parentPath.at(-1) ?? 0,
          nextPt,
          true
        );
      }
    }
    const cleaned = cleanupEmptiedLeaf(tx, nextPt.path);
    if (cleaned) nextPt = cleaned.point;
    let resetWholeRootBlock = false;
    if (wasWholeRoot) {
      const res = resetWholeRootAfterDelete(tx, root, {
        getDefaultParagraphType,
        isInlineTypeName,
        isSchemaInline,
        isTableGridNode,
        isVoidBlock,
      });
      if (res) {
        resetWholeRootBlock = res.reset;
        const { nextPt: resetNextPt } = res;
        if (resetNextPt) nextPt = resetNextPt;
      }
    }
    commitCollapsedSelection(tx, nextPt);
    if (
      cleaned?.marks &&
      !(wasWholeRoot && (rootNodesBefore.length > 1 || resetWholeRootBlock))
    ) {
      tx.setStoredMarks(cleaned.marks);
    }
  }, origin);
  if (wasCrossCell) {
    setCachedDomSel(null, 0, null, 0);
    syncSelectionToDOM(undefined, true);
  }
};

const handleRichCompositionStart: DomRichFeaturesModule['handleRichCompositionStart'] =
  (ctx, event) => {
    const {
      commitCollapsedSelection,
      deleteSelectionInTx,
      getActiveSelection,
      hasEqualTextMarks,
      isCollapsedSelection,
      ps,
      root,
      runTx,
      syncSelectionToDOM,
    } = ctx;
    if (!event.isTrusted || ctx.isReadOnly()) return;
    const activeSel = getActiveSelection();
    if (
      !activeSel ||
      isCollapsedSelection(activeSel) ||
      pathEquals(activeSel.anchor.path, activeSel.focus.path)
    ) {
      return;
    }
    ps.pointerDownInEditable = false;
    ps.pointerDownDragAnchor = null;
    ps.pointerDownTableAnchor = null;
    const startCommit = runTx(
      (tx: Transaction) => {
        const pt = deleteSelectionInTx(tx, activeSel, 'replace');
        const parentPath = pt.path.slice(0, -1);
        const leafIdx = pt.path.at(-1) ?? 0;
        const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
        if (parentNode && isElementNode(parentNode)) {
          const curLeaf = parentNode.children[leafIdx];
          const nextLeaf = parentNode.children[leafIdx + 1];
          if (
            curLeaf &&
            nextLeaf &&
            isTextNode(curLeaf) &&
            isTextNode(nextLeaf) &&
            hasEqualTextMarks(curLeaf, nextLeaf)
          ) {
            if (nextLeaf.text.length > 0) {
              tx.insertText(pt.path, curLeaf.text.length, nextLeaf.text, root);
            }
            tx.removeNodes(parentPath, leafIdx + 1, 1, root);
          }
        }
        commitCollapsedSelection(tx, pt);
      },
      'input:compositionStart',
      false
    );
    ctx.setCompStartedWithStartTx(startCommit !== null);
    syncSelectionToDOM(undefined, true);
  };

const handleRichCompositionUpdate: DomRichFeaturesModule['handleRichCompositionUpdate'] =
  (ctx, rawEvent) => {
    const data =
      typeof (rawEvent as CompositionEvent).data === 'string'
        ? (rawEvent as CompositionEvent).data
        : '';
    if (data.length === 0) return;
    const { compLease, editable, getDomSel, inEditable } = ctx;
    const keepCaretAfterFirstPreedit = () => {
      ctx.setCancelPreeditCaretInput(null);
      if (ctx.isDestroyed() || !compLease.active) return;
      const domSel = getDomSel();
      if (
        !domSel?.isCollapsed ||
        domSel.anchorNode?.nodeType !== 3 ||
        !inEditable(domSel.anchorNode)
      ) {
        return;
      }
      const tn = domSel.anchorNode as globalThis.Text;
      const startOff =
        (compLease.startPoint?.offset ?? 0) +
        (tn.data.startsWith('\uFEFF') ? 1 : 0);
      const expectedOff = startOff + data.length;
      if (
        domSel.anchorOffset !== expectedOff &&
        expectedOff <= tn.data.length &&
        tn.data.slice(startOff, expectedOff) === data
      ) {
        try {
          writeDOMSelectionPoints(domSel, tn, expectedOff, tn, expectedOff, {
            collapseWhenEqual: true,
          });
        } catch {
          // Ignore DOM selection collapse errors during active composition.
        }
      }
    };
    editable.addEventListener('input', keepCaretAfterFirstPreedit, {
      once: true,
    });
    ctx.setCancelPreeditCaretInput(() => {
      editable.removeEventListener('input', keepCaretAfterFirstPreedit);
    });
  };

const handleRichCompositionEnd: DomRichFeaturesModule['handleRichCompositionEnd'] =
  (ctx, rawEvent) => {
    const {
      commitInsertText,
      comparePoints,
      deleteSelectionInTx,
      editor,
      getActiveSelection,
      getActiveTextPoint,
      getBlock,
      getExplicitStoredMarks,
      hasCmdMw,
      insertTextWithStoredMarks,
      isCollapsedSelection,
      maybeScrollForSoftKeyboard,
      resyncBlock,
      runCmdMwInTx,
      runInputRules,
      runTx,
      slotView,
      syncSelectionToDOM,
    } = ctx;
    const {
      data,
      deferredIdx,
      hadStartTx,
      trackedCompSel,
      trackedStoredMarks,
    } = rawEvent as unknown as {
      data: string;
      deferredIdx: number;
      hadStartTx: boolean;
      trackedCompSel: TextSelection | null;
      trackedStoredMarks: Readonly<Record<string, unknown>> | null;
    };
    const activeSel = trackedCompSel ?? getActiveSelection();
    const curPt = activeSel
      ? comparePoints(activeSel.anchor, activeSel.focus) <= 0
        ? activeSel.anchor
        : activeSel.focus
      : getActiveTextPoint();
    if (!curPt) return;
    const blockIdx = curPt.path[0] ?? 0;
    if (data.length === 0) {
      resyncBlock(blockIdx);
      if (deferredIdx >= 0 && trackedCompSel) {
        runTx(
          (tx: Transaction) => {
            tx.setSelection(trackedCompSel);
          },
          'input:compositionEnd',
          false
        );
      }
      syncSelectionToDOM(undefined, true);
      return;
    }
    const commitComposedText = (
      inserted: string,
      usePostMwSelection: boolean
    ): Point | null => {
      const effectiveSel = usePostMwSelection
        ? (getActiveSelection() ?? activeSel)
        : activeSel;
      const effectivePt = usePostMwSelection
        ? (getActiveTextPoint() ?? curPt)
        : curPt;
      if (!effectivePt) return null;
      const storedMarks = usePostMwSelection
        ? getExplicitStoredMarks()
        : trackedCompSel !== null
          ? trackedStoredMarks
          : editor.read.marks();
      if (storedMarks === null) {
        return commitInsertText(
          inserted,
          'input:compositionEnd',
          false,
          effectiveSel,
          effectivePt
        );
      }
      let nextCaret: Point | null = null;
      const hasRange = Boolean(
        effectiveSel && !isCollapsedSelection(effectiveSel)
      );
      const committed = runTx(
        (tx: Transaction) => {
          const pt = hasRange
            ? deleteSelectionInTx(tx, effectiveSel as TextSelection, 'replace')
            : effectivePt;
          if (!hasRange) {
            const linkExitCaret = ctx.insertTextExitingInlineLink(
              tx,
              pt,
              inserted
            );
            if (linkExitCaret) {
              nextCaret = linkExitCaret;
              return;
            }
          }
          nextCaret = insertTextWithStoredMarks(tx, pt, inserted, storedMarks);
        },
        'input:compositionEnd',
        false
      );
      return committed || ctx.getActiveOuterCmdTxDepth() > 0 ? nextCaret : null;
    };
    let caretAfter: Point | null = null;
    if (hasCmdMw('insertText')) {
      const selBeforeMw = getActiveSelection();
      let baseRan = false;
      runCmdMwInTx(
        'insertText',
        { text: data },
        (resolved: unknown) => {
          baseRan = true;
          const nextText =
            typeof resolved === 'string'
              ? resolved
              : resolved &&
                  typeof resolved === 'object' &&
                  typeof (resolved as { readonly text?: unknown }).text ===
                    'string'
                ? (resolved as { readonly text: string }).text
                : data;
          const selAfterMw = getActiveSelection();
          const selectionMovedByMw = Boolean(
            selAfterMw &&
            (!selBeforeMw ||
              !pathEquals(selAfterMw.anchor.path, selBeforeMw.anchor.path) ||
              selAfterMw.anchor.offset !== selBeforeMw.anchor.offset ||
              !pathEquals(selAfterMw.focus.path, selBeforeMw.focus.path) ||
              selAfterMw.focus.offset !== selBeforeMw.focus.offset)
          );
          caretAfter = commitComposedText(nextText, selectionMovedByMw);
          return caretAfter;
        },
        {
          merge: false,
          origin: 'input:compositionEnd',
          tags: ['semantic-command'],
        }
      );
      if (!baseRan) caretAfter = getActiveTextPoint();
    } else {
      caretAfter = commitComposedText(data, false);
    }
    if (hadStartTx && caretAfter) mergeCompositionStartHistory(editor);
    if (caretAfter) runInputRules(caretAfter);
    if (!caretAfter) {
      resyncBlock(blockIdx);
      syncSelectionToDOM();
    } else {
      const resyncIdx = caretAfter.path[0] ?? blockIdx;
      const blockNode = getBlock(resyncIdx);
      const blockEl = slotView.getBlockElement(resyncIdx);
      const isSinglePlainLeaf =
        blockNode &&
        isElementNode(blockNode) &&
        blockNode.children.length === 1 &&
        isTextNode(blockNode.children[0]) &&
        Object.keys(blockNode.children[0]).length === 1;
      if (
        (isSinglePlainLeaf && blockEl && blockEl.childNodes.length > 1) ||
        (blockNode && isElementNode(blockNode) && blockNode.children.length > 1)
      ) {
        resyncBlock(resyncIdx);
        syncSelectionToDOM();
      } else if (deferredIdx >= 0) {
        syncSelectionToDOM();
      }
    }
    maybeScrollForSoftKeyboard();
  };

const focusDomHostRich: DomRichFeaturesModule['focusDomHostRich'] = (
  ctx,
  focusOpts
) => {
  const {
    editor,
    getLastFocusedViewForEditor,
    getMountedViewsForEditor,
    isFocused,
    isSubView,
    isViewContainedIn,
    isViewFocused,
    mountedViewEntry,
    normalizeTargetRoot,
    resolveDomPoint,
    root,
  } = ctx;
  const preFocusSel = editor.read.selection();
  const requestedRoot =
    focusOpts && typeof focusOpts.root === 'string'
      ? focusOpts.root === 'main'
        ? undefined
        : focusOpts.root
      : undefined;
  let targetView: any = null;
  if (focusOpts && typeof focusOpts.root === 'string') {
    targetView =
      getMountedViewsForEditor(editor).find(
        (v: any) => v.root === requestedRoot
      ) ?? mountedViewEntry;
  } else {
    if (preFocusSel) {
      const rawSelRoot = SelectionApi.root(preFocusSel);
      const selRoot = normalizeTargetRoot(rawSelRoot);
      if (selRoot !== root) {
        targetView =
          getMountedViewsForEditor(editor).find(
            (v: any) =>
              v.root === selRoot &&
              (isSubView
                ? isViewContainedIn(v, mountedViewEntry)
                : v.editable.isConnected)
          ) ?? null;
      }
    }
    if (!targetView) {
      targetView = isSubView
        ? mountedViewEntry
        : mountedViewEntry.editable.isConnected
          ? mountedViewEntry
          : (getLastFocusedViewForEditor(editor) ?? mountedViewEntry);
    }
  }
  const stopTransientSelectionChange = (ev: Event) => {
    ev.stopImmediatePropagation();
  };
  const targetDoc = targetView.editable.ownerDocument;
  const targetRootNode = targetView.editable.getRootNode();
  targetDoc.addEventListener(
    'selectionchange',
    stopTransientSelectionChange,
    true
  );
  if (targetRootNode.nodeType === 11) {
    targetRootNode.addEventListener(
      'selectionchange',
      stopTransientSelectionChange,
      true
    );
  }
  let focused = false;
  try {
    targetView.editable.focus(focusOpts);
    focused = isViewFocused(targetView) || isFocused();
    if (focused) {
      const isPreFocusTextInTarget = Boolean(
        preFocusSel &&
        preFocusSel.kind === 'text' &&
        (preFocusSel.root === 'main' ? undefined : preFocusSel.root) ===
          targetView.root
      );
      if (isPreFocusTextInTarget && preFocusSel?.kind === 'text') {
        const curSel = editor.read.selection();
        if (
          !curSel ||
          curSel.kind !== 'text' ||
          !pathEquals(curSel.anchor.path, preFocusSel.anchor.path) ||
          curSel.anchor.offset !== preFocusSel.anchor.offset ||
          !pathEquals(curSel.focus.path, preFocusSel.focus.path) ||
          curSel.focus.offset !== preFocusSel.focus.offset
        ) {
          editor.tx((t: Transaction) => t.selection.set(preFocusSel), {
            origin: 'focus:restore',
          });
        }
      }
      targetView.syncSelectionToDOM(undefined, true);
      if (
        isPreFocusTextInTarget &&
        preFocusSel?.kind === 'text' &&
        targetView === mountedViewEntry &&
        !resolveDomPoint(preFocusSel.anchor)
      ) {
        const domSel =
          targetDoc.defaultView?.getSelection?.() ??
          targetDoc.getSelection?.() ??
          null;
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          domSel.anchorNode &&
          targetView.editable.contains(domSel.anchorNode)
        ) {
          try {
            clearDOMSelection(domSel);
          } catch {
            // ignore
          }
        }
      }
    }
  } finally {
    targetDoc.removeEventListener(
      'selectionchange',
      stopTransientSelectionChange,
      true
    );
    if (targetRootNode.nodeType === 11) {
      targetRootNode.removeEventListener(
        'selectionchange',
        stopTransientSelectionChange,
        true
      );
    }
  }
  return focused;
};

const redrawBlocksRich: DomRichFeaturesModule['redrawBlocksRich'] = (
  ctx,
  keys,
  injectRefresh
) => {
  const {
    editor,
    patchMountedBlocks,
    repairTextHosts,
    root,
    slotView,
    syncAfterDom,
    syncWidgets,
  } = ctx;
  const subtreeMatchesAnyKey = (
    node: Descendant,
    keySet: ReadonlySet<string>
  ): boolean => {
    const k = editor.read.key(node, root);
    if (k !== null && keySet.has(String(k))) return true;
    return (
      isElementNode(node) &&
      node.children.some((ch) => subtreeMatchesAnyKey(ch, keySet))
    );
  };
  const subtreeHasAuthored = (node: Descendant): boolean =>
    (node as { readonly authored?: unknown }).authored !== undefined ||
    (isElementNode(node) && node.children.some(subtreeHasAuthored));
  const domHasAuthoredAttrs = (domEl: HTMLElement | null): boolean =>
    Boolean(
      domEl &&
      (domEl.hasAttribute('data-editor-authored-kind') ||
        domEl.hasAttribute('data-editor-authored-change') ||
        domEl.querySelector(
          '[data-editor-authored-kind], [data-editor-authored-change]'
        ) !== null)
    );
  const children = editor.read.children(root);
  if (injectRefresh) {
    const { patched: injectPatched } = patchMountedBlocks(
      children,
      (i: number, block: Descendant) => {
        const domEl = slotView.getBlockElement(i);
        if (!domEl) return false;
        if (subtreeHasAuthored(block) || domHasAuthoredAttrs(domEl)) {
          return true;
        }
        if (domEl.hasAttribute('data-widget-key')) return false;
        if (domEl.hasAttribute('placeholder')) return true;
        return (
          isElementNode(block) &&
          block.children.length === 1 &&
          isTextNode(block.children[0]) &&
          block.children[0].text.length === 0
        );
      }
    );
    if (injectPatched) {
      repairTextHosts?.();
      ctx.mountedViewEntry.syncSelectionToDOM(undefined, true);
    }
    return;
  }
  const keySet =
    Array.isArray(keys) && keys.length > 0 ? new Set(keys.map(String)) : null;
  const { patched } = patchMountedBlocks(
    children,
    (i: number, block: Descendant) =>
      keySet
        ? subtreeMatchesAnyKey(block, keySet)
        : subtreeHasAuthored(block) ||
          domHasAuthoredAttrs(slotView.getBlockElement(i))
  );
  if (patched) {
    syncWidgets();
    syncAfterDom();
    repairTextHosts?.();
    ctx.mountedViewEntry.syncSelectionToDOM(undefined, true);
  }
};

const handleNonTextSyncSelectionRich: DomRichFeaturesModule['handleNonTextSyncSelectionRich'] =
  (ctx, rawSel) => {
    const {
      FORM_TAGS,
      doc,
      editable,
      getDomSel,
      getEditableActiveElement,
      getNodeSelectionFocus,
      inEditable,
      isInsideNestedEditorRoot,
      ps,
      resolveNodeSelectionFocusTarget,
      root,
      setCachedDomSel,
      setLastInteractedEditable,
    } = ctx;
    const clearDomSelInThisRoot = (s: globalThis.Selection | null) => {
      if (
        s &&
        s.rangeCount > 0 &&
        ((s.anchorNode &&
          inEditable(s.anchorNode) &&
          !isInsideNestedEditorRoot(editable, s.anchorNode)) ||
          (s.focusNode &&
            inEditable(s.focusNode) &&
            !isInsideNestedEditorRoot(editable, s.focusNode)))
      ) {
        ps.suppressSelectionSync = true;
        try {
          clearDOMSelection(s);
          setCachedDomSel(null, 0, null, 0);
        } finally {
          ps.suppressSelectionSync = false;
        }
      }
    };
    const rawSelRoot = (rawSel as { readonly root?: string }).root;
    const normRawSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
    if (normRawSelRoot === root) {
      ps.focusNonTextGuardUntil = Math.max(
        ps.focusNonTextGuardUntil,
        performance.now() + 150
      );
    }
    clearDomSelInThisRoot(getDomSel());
    if (rawSel.kind === 'node' || rawSel.kind === 'grid') {
      if (ps.pointerUpSelectionSyncTimer !== null) {
        clearTimeout(ps.pointerUpSelectionSyncTimer);
        ps.pointerUpSelectionSyncTimer = null;
      }
      ps.pointerUpSelectionSync = false;
      ps.allowVirtualizedPointerUp = false;
      if (normRawSelRoot === root) {
        const focusTarget =
          rawSel.kind === 'node'
            ? resolveNodeSelectionFocusTarget(getNodeSelectionFocus())
            : editable;
        const activeEl = getEditableActiveElement();
        const hasExternalFocus = Boolean(
          doc.hasFocus?.() &&
          activeEl &&
          activeEl !== doc.body &&
          activeEl !== doc.documentElement &&
          !editable.contains(activeEl) &&
          activeEl !== focusTarget
        );
        const gridFocusBlocked =
          rawSel.kind === 'grid' &&
          Boolean(
            activeEl &&
            (editable.contains(activeEl) ||
              FORM_TAGS.has(activeEl.tagName) ||
              activeEl.getAttribute('contenteditable') === 'true')
          );
        if (
          focusTarget &&
          focusTarget.isConnected &&
          activeEl !== focusTarget &&
          !hasExternalFocus &&
          !ctx.hasActiveDragSession(doc) &&
          !gridFocusBlocked
        ) {
          setLastInteractedEditable(editable);
          focusTarget.focus({ preventScroll: true });
        }
        clearDomSelInThisRoot(getDomSel());
      }
    }
  };

const handleOnInputFallbackRich: DomRichFeaturesModule['handleOnInputFallbackRich'] =
  (ctx, rawEvent, pendingNonCancel) => {
    const {
      ORIGIN_INSERT,
      applyTextInsertWithMw,
      clearNonTextDomSelection,
      commitCollapsedSelection,
      compLease,
      computeTextDiff,
      editable,
      editor,
      findEnclosingBlockEl,
      findEnclosingVoidPath,
      getActiveSelection,
      getActiveTextPoint,
      getBlock,
      getDomSel,
      getExplicitStoredMarks,
      getSelectionHintIdx,
      hasCmdMw,
      inEditable,
      isCollapsedSelection,
      isForeign,
      isPointOrSelectionReadOnly,
      isSessionBound,
      maybeScrollForSoftKeyboard,
      repairRejectedInputDom,
      resyncBlock,
      root,
      runCmdMwInTx,
      runInputRules,
      runTx,
      scheduleCaretReveal,
      setCachedDomSel,
      syncSelectionToDOM,
    } = ctx;
    if (pendingNonCancel) {
      if (
        !compLease.active &&
        !ctx.isReadOnly() &&
        isSessionBound(
          pendingNonCancel.boundSession,
          pendingNonCancel.boundEpoch
        )
      ) {
        const activeSel = getActiveSelection();
        const effectiveSel = pendingNonCancel.targetRange ?? activeSel;
        const effectiveIsRange =
          effectiveSel !== null && !isCollapsedSelection(effectiveSel);
        const basePt = pendingNonCancel.targetRange
          ? pendingNonCancel.targetRange.anchor
          : getActiveTextPoint();
        const domAnchor = getDomSel()?.anchorNode ?? null;
        const domBlockEl =
          domAnchor && inEditable(domAnchor)
            ? findEnclosingBlockEl(editable, domAnchor, getSelectionHintIdx())
            : null;
        const fallbackBlockIdx =
          (domBlockEl && typeof domBlockEl.__edBlockIdx === 'number'
            ? domBlockEl.__edBlockIdx
            : null) ??
          basePt?.path[0] ??
          effectiveSel?.anchor.path[0] ??
          null;
        if (
          (effectiveIsRange || basePt) &&
          !isPointOrSelectionReadOnly(effectiveSel, basePt) &&
          !(!effectiveIsRange && basePt && findEnclosingVoidPath(basePt.path))
        ) {
          const caretAfter = applyTextInsertWithMw(
            pendingNonCancel.data,
            effectiveSel,
            basePt,
            getExplicitStoredMarks()
          );
          if (caretAfter) {
            resyncBlock(caretAfter.path[0]);
            runInputRules(caretAfter);
            setCachedDomSel(null, 0, null, 0);
            syncSelectionToDOM(undefined, true);
            scheduleCaretReveal();
            maybeScrollForSoftKeyboard();
          } else {
            repairRejectedInputDom(fallbackBlockIdx, effectiveSel, true);
          }
        } else {
          repairRejectedInputDom(fallbackBlockIdx, effectiveSel, true);
        }
      }
      return;
    }
    if (
      ctx.isIgnoredNonTextComposition() ||
      ctx.isRecentlyIgnoredNonTextComposition() ||
      (!compLease.active &&
        editor.read.selection() !== null &&
        editor.read.selection()?.kind !== 'text')
    ) {
      if (!isForeign(rawEvent.target)) clearNonTextDomSelection(true);
      return;
    }
    if (
      ctx.getLastBeforeInputHandled() ||
      compLease.active ||
      ctx.isReadOnly() ||
      isForeign(rawEvent.target)
    ) {
      return;
    }
    const inputEv = rawEvent as InputEvent;
    const evType =
      typeof inputEv.inputType === 'string' ? inputEv.inputType : '';
    if (
      evType &&
      evType !== 'insertText' &&
      evType !== 'insertReplacementText'
    ) {
      return;
    }
    const data = typeof inputEv.data === 'string' ? inputEv.data : null;
    const domSel = getDomSel();
    const activeSel = getActiveSelection();
    const activePt = getActiveTextPoint();
    const anchorNode = domSel?.anchorNode ?? null;
    const blockEl =
      anchorNode && inEditable(anchorNode)
        ? findEnclosingBlockEl(editable, anchorNode, getSelectionHintIdx())
        : null;
    const blockIdx =
      blockEl && typeof blockEl.__edBlockIdx === 'number'
        ? blockEl.__edBlockIdx
        : null;
    if (isPointOrSelectionReadOnly(activeSel, activePt)) {
      repairRejectedInputDom(blockIdx ?? activePt?.path[0] ?? null, activeSel);
      return;
    }
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
    if (isRange && data !== null) {
      const caretAfter = applyTextInsertWithMw(
        data,
        activeSel,
        null,
        editor.read.marks()
      );
      if (caretAfter) {
        resyncBlock(caretAfter.path[0]);
        runInputRules(caretAfter);
        syncSelectionToDOM();
      } else {
        repairRejectedInputDom(blockIdx, activeSel);
      }
      return;
    }
    if (blockEl && blockIdx !== null) {
      const blockNode = getBlock(blockIdx);
      if (
        blockNode &&
        isElementNode(blockNode) &&
        blockNode.children.length === 1 &&
        isTextNode(blockNode.children[0])
      ) {
        const modelText = blockNode.children[0].text;
        const domText = collectOwnLeafTextNodes(blockEl)
          .map((t) => t.data.replaceAll('\uFEFF', ''))
          .join('');
        if (modelText.endsWith('\n') && domText === `${modelText}\n`) return;
        if (domText !== modelText) {
          const {
            insert: insStr,
            prefix,
            remLen: delLen,
          } = computeTextDiff(modelText, domText);
          const path: Path = [blockIdx, 0];
          const caretAfter: Point = { offset: prefix + insStr.length, path };
          const applyDiff = () =>
            runTx((tx: Transaction) => {
              if (delLen > 0) tx.deleteText(path, prefix, delLen, root);
              if (insStr.length > 0) tx.insertText(path, prefix, insStr, root);
              commitCollapsedSelection(tx, caretAfter);
            }, ORIGIN_INSERT);
          const committed =
            insStr.length > 0 && hasCmdMw('insertText')
              ? runCmdMwInTx('insertText', { text: insStr }, applyDiff, {
                  origin: ORIGIN_INSERT,
                  tags: ['semantic-command'],
                }).committed
              : applyDiff();
          if (committed) {
            resyncBlock(blockIdx);
            runInputRules(caretAfter);
            syncSelectionToDOM();
          } else {
            repairRejectedInputDom(blockIdx, activeSel);
          }
          return;
        }
      }
    }
    if (data !== null && data.length > 0 && activePt) {
      const caretAfter = applyTextInsertWithMw(data, activeSel, activePt, null);
      if (caretAfter) {
        resyncBlock(caretAfter.path[0]);
        runInputRules(caretAfter);
        syncSelectionToDOM();
      } else {
        repairRejectedInputDom(blockIdx ?? activePt.path[0], activeSel);
      }
    }
  };

const handleTripleClickRich: DomRichFeaturesModule['handleTripleClickRich'] = (
  ctx,
  mouseEv,
  resolveCaretPointFromCoords
) => {
  const {
    editable,
    editor,
    findEnclosingBlockEl,
    findFirstLeafPath,
    findLastLeafPoint,
    fromDOMPoint,
    getBlock,
    getSelectionHintIdx,
    isForeign,
    isVoidBlock,
    ps,
    readNode,
    resolveBlockPathForPoint,
    root,
    syncSelectionToDOM,
    withRoot,
  } = ctx;
  if (mouseEv.button !== 0 || mouseEv.detail < 3 || isForeign(mouseEv.target)) {
    return false;
  }
  const targetNode = mouseEv.target instanceof Node ? mouseEv.target : null;
  const blockEl = targetNode
    ? findEnclosingBlockEl(editable, targetNode, getSelectionHintIdx())
    : null;
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return false;
  const blockIdx = blockEl.__edBlockIdx;
  const topBlock = getBlock(blockIdx);
  if (!topBlock || !isElementNode(topBlock) || isVoidBlock(topBlock)) {
    return false;
  }
  const hitPt =
    resolveCaretPointFromCoords(mouseEv.clientX, mouseEv.clientY) ??
    (targetNode
      ? fromDOMPoint(editable, getBlock, targetNode, 0, blockIdx)
      : null);
  const hitLeaf = hitPt ? readNode(hitPt.path) : null;
  let startPt: Point;
  let endPt: Point;
  if (hitPt && hitLeaf && isTextNode(hitLeaf) && hitLeaf.text.includes('\n')) {
    const txt = hitLeaf.text;
    const off = Math.max(0, Math.min(hitPt.offset, txt.length));
    const prevNl = off > 0 ? txt.lastIndexOf('\n', off - 1) : -1;
    const nextNl = txt.indexOf('\n', off);
    startPt = { offset: prevNl !== -1 ? prevNl + 1 : 0, path: hitPt.path };
    endPt = { offset: nextNl !== -1 ? nextNl : txt.length, path: hitPt.path };
  } else {
    const resolvedBlockPath = hitPt
      ? resolveBlockPathForPoint(hitPt)
      : [blockIdx];
    const resolvedBlock = readNode(resolvedBlockPath);
    const useResolved = Boolean(
      resolvedBlock &&
      isElementNode(resolvedBlock) &&
      !isVoidBlock(resolvedBlock)
    );
    const targetBlockPath = useResolved ? resolvedBlockPath : [blockIdx];
    const targetBlock = (useResolved ? resolvedBlock : topBlock) as ElementNode;
    startPt = {
      offset: 0,
      path: findFirstLeafPath(targetBlock.children, targetBlockPath),
    };
    endPt = findLastLeafPoint(targetBlock, targetBlockPath);
    ps.tripleClickedBlockPath = [...targetBlockPath];
  }
  ps.pointerDownInEditable = true;
  ps.pendingKeyNavClamp = null;
  ps.focusNonTextGuardUntil = 0;
  // native-override: select full target block in model on triple click instead of native DOM
  mouseEv.preventDefault();
  editor.tx(
    (tx) => {
      tx.setSelection({
        anchor: withRoot(startPt),
        focus: withRoot(endPt),
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      });
    },
    { origin: 'dom:selection', save: false }
  );
  editable.focus({ preventScroll: true });
  syncSelectionToDOM();
  return true;
};

const commitMultilinePlainTextPasteRich: DomRichFeaturesModule['commitMultilinePlainTextPasteRich'] =
  (ctx, lines, activeSel, isRange, basePt) => {
    const {
      ORIGIN_PASTE,
      commitCollapsedSelection,
      deleteSelectionInTx,
      editor,
      insertTextWithStoredMarks,
      isInlineTypeName,
      isSchemaInline,
      nextSiblingPath,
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

const normalizeBuiltInPasteSliceRich: DomRichFeaturesModule['normalizeBuiltInPasteSliceRich'] =
  (ctx, builtInSlice, targetPtForPaste, text, commitPlainTextPaste) => {
    const {
      hasCmdMw,
      isInlineTypeName,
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

const getDeepestActiveElement = (startDoc: Document): Element | null => {
  let active: Element | null = startDoc.activeElement;
  const seen = new Set<Element>();
  while (active && !seen.has(active)) {
    seen.add(active);
    if (active.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
      continue;
    }
    if (active.tagName === 'IFRAME') {
      try {
        const frameActive = (active as HTMLIFrameElement).contentDocument
          ?.activeElement;
        if (frameActive) {
          active = frameActive;
          continue;
        }
      } catch {
        // Ignore cross-origin iframes.
      }
    }
    break;
  }
  return active;
};

const findDOMNodeForTargetRich: DomRichFeaturesModule['findDOMNodeForTargetRich'] =
  (ctx, target) => {
    const {
      doc,
      editable,
      editor,
      findDOMNodeInView,
      getLastFocusedViewForEditor,
      getMountedViewsForEditor,
      isSameRootEditor,
      isSubView,
      isViewContainedIn,
      isViewFocused,
      mountedViewEntry,
    } = ctx;
    if (target instanceof HTMLElement) return target;
    if (target === editor || isSameRootEditor(target, editor)) {
      const views = getMountedViewsForEditor(editor);
      const deepestActive = getDeepestActiveElement(doc);
      const focusedViews: any[] = [];
      for (const v of views) {
        if (
          (deepestActive &&
            (v.editable === deepestActive ||
              v.editable.contains(deepestActive))) ||
          isViewFocused(v)
        ) {
          focusedViews.push(v);
        }
      }
      if (focusedViews.length > 0) {
        let deepest = focusedViews[0];
        for (let i = 1; i < focusedViews.length; i += 1) {
          const cand = focusedViews[i];
          if (isViewContainedIn(cand, deepest)) {
            deepest = cand;
          } else if (
            deepestActive &&
            (cand.editable === deepestActive ||
              cand.editable.contains(deepestActive)) &&
            !(
              deepest.editable === deepestActive ||
              deepest.editable.contains(deepestActive)
            )
          ) {
            deepest = cand;
          }
        }
        return deepest.editable;
      }
      if (isSubView) return editable;
      return getLastFocusedViewForEditor(editor)?.editable ?? editable;
    }
    const localHit = findDOMNodeInView(mountedViewEntry, target);
    if (localHit) return localHit;
    for (const v of getMountedViewsForEditor(editor)) {
      if (v === mountedViewEntry) continue;
      const hit = findDOMNodeInView(v, target);
      if (hit) return hit;
    }
    return null;
  };

const revealMountRich: DomRichFeaturesModule['revealMountRich'] = (
  ctx,
  target,
  scrollOpts
) => {
  const {
    doc,
    editable,
    editor,
    findDOMNodeForTarget,
    foreignSurfaces,
    getMountScrollMod,
    getMountedViewsForEditor,
    hasKeys,
    isDestroyed,
    isSubView,
    isViewContainedIn,
    liveViewport,
    mountedViewEntry,
    resolvePointToDOM,
    resolvePrimaryScrollContainer,
    resolveRangeToDOM,
    revealVirtualBlockIfOffscreen,
    root,
    setMountScrollMod,
    slotView,
  } = ctx;
  const getMountedViewsForReveal = (): readonly MountedViewEntry[] => {
    const views = getMountedViewsForEditor(editor);
    const contained: MountedViewEntry[] = [];
    const rest: MountedViewEntry[] = [];
    for (const v of views) {
      if (isViewContainedIn(v, mountedViewEntry)) contained.push(v);
      else rest.push(v);
    }
    if (isSubView) {
      const ownParent = (editor as { readonly editor?: Editor }).editor;
      const related = rest.filter((v) => {
        if (!v.editable.isConnected) return false;
        const vParent = (v.editor as { readonly editor?: Editor }).editor;
        return (
          v.editor === editor ||
          vParent === editor ||
          (ownParent !== undefined && vParent === ownParent)
        );
      });
      return [...contained, ...related];
    }
    return [...contained, ...rest];
  };
  const findMountedNestedView = (
    targetRoot: string
  ): MountedViewEntry | undefined =>
    getMountedViewsForReveal().find((v) => v.root === targetRoot);
  const targetObj = target as Record<string, any> | null | undefined;
  const rawTargetRoot =
    targetObj && typeof targetObj === 'object'
      ? (targetObj.root ??
        (hasKeys(targetObj, 'anchor', 'focus') &&
        targetObj.anchor &&
        typeof targetObj.anchor === 'object'
          ? (targetObj.anchor as { readonly root?: unknown }).root
          : undefined))
      : undefined;
  const normTargetRoot =
    typeof rawTargetRoot === 'string' &&
    rawTargetRoot.length > 0 &&
    rawTargetRoot !== 'main'
      ? rawTargetRoot
      : undefined;

  if (normTargetRoot !== undefined && normTargetRoot !== root) {
    const mountedNested = findMountedNestedView(normTargetRoot);
    if (mountedNested && mountedNested !== mountedViewEntry) {
      return Boolean(mountedNested.reveal?.(target, scrollOpts));
    }
  }

  const args = {
    doc,
    editable,
    findDOMNodeForTarget,
    foreignSurfaces,
    getBlockElement: slotView.getBlockElement,
    getMountedViews: getMountedViewsForReveal,
    getRootChildren: () => editor.read.children(root),
    isDestroyed,
    isVirtualized: Boolean(slotView?.isVirtualized),
    liveViewport,
    mountedViewEntry,
    resolvePointToDOM,
    resolvePrimaryScrollContainer,
    resolveRangeToDOM,
    revealVirtualBlockIfOffscreen,
    root,
    scrollOpts,
    target,
  };

  const isSameRoot = normTargetRoot === undefined || normTargetRoot === root;
  const targetPath: Path | null = Array.isArray(target)
    ? (target as Path)
    : hasKeys(targetObj, 'anchor', 'focus') &&
        hasKeys(targetObj?.anchor, 'path', 'offset') &&
        Array.isArray(targetObj?.anchor.path)
      ? (targetObj.anchor.path as Path)
      : hasKeys(targetObj, 'path', 'offset') && Array.isArray(targetObj?.path)
        ? (targetObj.path as Path)
        : null;
  const revealLocalPath = (): boolean => {
    let revealed = false;
    if (
      targetPath &&
      targetPath.length > 0 &&
      typeof liveViewport?.reveal === 'function' &&
      liveViewport.reveal(targetPath, 'auto') === true
    ) {
      revealed = true;
    }
    if (
      slotView?.isVirtualized &&
      targetPath &&
      typeof targetPath[0] === 'number' &&
      revealVirtualBlockIfOffscreen(targetPath[0])
    ) {
      revealed = true;
    }
    return revealed;
  };

  if (isSameRoot && scrollOpts === undefined) {
    const didReveal = revealLocalPath();
    const domEl: HTMLElement | null =
      findDOMNodeForTarget(targetPath ?? target) ??
      (targetPath && typeof targetPath[0] === 'number'
        ? slotView.getBlockElement(targetPath[0])
        : null);
    const foreignEl = domEl
      ? domEl.getAttribute('data-foreign-surface') === 'external-text'
        ? domEl
        : (domEl.querySelector<HTMLElement>(
            '[data-foreign-surface="external-text"]'
          ) ??
          domEl.closest<HTMLElement>('[data-foreign-surface]') ??
          null)
      : null;
    if (!foreignEl) return didReveal;
  }

  const mountScrollMod = getMountScrollMod();
  if (mountScrollMod) return mountScrollMod.revealInMount(args);
  const didReveal = revealLocalPath();
  void import('./mount-scroll').then((mod) => {
    setMountScrollMod(mod);
    if (!isDestroyed()) mod.revealInMount(args);
  });
  const shouldScroll = !(
    scrollOpts &&
    typeof scrollOpts === 'object' &&
    scrollOpts.scroll === false
  );
  return shouldScroll || didReveal;
};

const resolveBeforeInputTargetRangeRich: DomRichFeaturesModule['resolveBeforeInputTargetRangeRich'] =
  (ctx, event, cachedActiveSel) => {
    const ranges =
      typeof event.getTargetRanges === 'function'
        ? event.getTargetRanges()
        : [];
    if (!ranges || ranges.length === 0) return null;
    const tr = ranges[0];
    if (!tr) return null;
    const isCollapsedRange =
      tr.startContainer === tr.endContainer && tr.startOffset === tr.endOffset;
    const { aNode, aOff, fNode } = ctx.getCachedDomSel();
    if (
      cachedActiveSel &&
      ctx.isCollapsedSelection(cachedActiveSel) &&
      aNode !== null &&
      aNode === fNode &&
      tr.startContainer === aNode &&
      tr.endContainer === aNode
    ) {
      if (isCollapsedRange && tr.startOffset === aOff) return cachedActiveSel;
      if (
        !isCollapsedRange &&
        aNode.nodeType === 3 &&
        tr.endOffset === aOff &&
        tr.startOffset < tr.endOffset &&
        cachedActiveSel.anchor.offset === aOff
      ) {
        const leaf = ctx.readNode(cachedActiveSel.anchor.path);
        if (
          leaf &&
          isTextNode(leaf) &&
          leaf.text.length === (aNode as globalThis.Text).data.length
        ) {
          return {
            anchor: ctx.withRoot({
              offset: tr.startOffset,
              path: cachedActiveSel.anchor.path,
            }),
            focus: cachedActiveSel.anchor,
            kind: 'text',
            ...(ctx.root !== undefined ? { root: ctx.root } : {}),
          };
        }
      }
    }
    if (
      !ctx.inEditable(tr.startContainer) ||
      !ctx.inEditable(tr.endContainer) ||
      ctx.isForeign(tr.startContainer) ||
      ctx.isForeign(tr.endContainer)
    ) {
      return null;
    }
    const hintIdx = ctx.getSelectionHintIdx();
    const startPt = ctx.resolveDOMSelectionPoint(
      tr.startContainer,
      tr.startOffset,
      hintIdx,
      isCollapsedRange
    );
    const endPt = isCollapsedRange
      ? startPt
      : ctx.resolveDOMSelectionPoint(
          tr.endContainer,
          tr.endOffset,
          startPt?.path[0] ?? hintIdx,
          false
        );
    if (!startPt || !endPt) return null;
    return {
      anchor: ctx.withRoot(startPt),
      focus: ctx.withRoot(endPt),
      kind: 'text',
      ...(ctx.root !== undefined ? { root: ctx.root } : {}),
    };
  };

const executeInsertParagraphRich: DomRichFeaturesModule['executeInsertParagraphRich'] =
  (ctx, activeSel, isRange) => {
    const {
      commitCollapsedSelection,
      deleteSelectionInTx,
      editor,
      findEnclosingVoidPath,
      getActiveSelection,
      getActiveTextPoint,
      getDefaultParagraphType,
      hasCmdMw,
      insertParagraphAfterVoid,
      isCollapsedSelection,
      isCrossCellSelection,
      isInlineTypeName,
      isObjectBlock,
      isSchemaInline,
      isTableCellNode,
      isTextOnlyCellNode,
      maybeScrollForSoftKeyboard,
      nextSiblingPath,
      readNode,
      resolveBlockPathForPoint,
      root,
      runCmdMw,
      runInputRules,
      runTx,
      scheduleCaretReveal,
    } = ctx;
    const runDefaultInsertParagraph = () => {
      if (isRange && activeSel && isCrossCellSelection(activeSel)) return null;
      const basePt = getActiveTextPoint();
      if (!isRange && !basePt) return null;
      const targetPt =
        isRange && activeSel ? activeSel.anchor : (basePt as Point);
      if (!isRange) {
        const voidBlockPath = findEnclosingVoidPath(targetPt.path);
        if (
          voidBlockPath &&
          voidBlockPath.length === 1 &&
          !isInlineTypeName(
            (readNode(voidBlockPath) as ElementNode | null)?.type ?? '',
            isSchemaInline
          )
        ) {
          return insertParagraphAfterVoid(
            voidBlockPath,
            'input:insertParagraph'
          );
        }
      }
      const targetBlock = readNode(resolveBlockPathForPoint(targetPt));
      if (
        targetBlock &&
        isElementNode(targetBlock) &&
        isTableCellNode(targetBlock) &&
        isTextOnlyCellNode(targetBlock)
      ) {
        return null;
      }
      if (!isRange && basePt && runInputRules(basePt, 'break')) {
        scheduleCaretReveal();
        maybeScrollForSoftKeyboard();
        return null;
      }
      const curSel = getActiveSelection();
      const curIsRange = curSel !== null && !isCollapsedSelection(curSel);
      const curBasePt = getActiveTextPoint();
      if (!curIsRange && !curBasePt) return null;
      const storedMarksBeforeEnter = editor.read.marks();
      const res = runTx((tx: Transaction) => {
        const pt = curIsRange
          ? deleteSelectionInTx(tx, curSel, 'replace')
          : (curBasePt as Point);
        const parentPath = pt.path.slice(0, -1);
        const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
        const splitInline =
          parentNode &&
          isElementNode(parentNode) &&
          isInlineTypeName(parentNode.type, isSchemaInline) &&
          parentPath.length >= 2;
        const blockPath = splitInline ? parentPath.slice(0, -1) : parentPath;
        const curBlockForEnter = getNodeAtDoc(tx.getValue(), blockPath, root);
        if (
          curBlockForEnter &&
          isElementNode(curBlockForEnter) &&
          isObjectBlock(curBlockForEnter)
        ) {
          splitObjectBlockOnEnter(tx, {
            blockPath,
            commitCollapsedSelection,
            curBlockForEnter,
            getDefaultParagraphType,
            pt,
            root,
            splitInline,
          });
          return;
        }
        if (splitInline) {
          tx.splitNode(
            blockPath,
            (parentPath.at(-1) ?? 0) + 1,
            undefined,
            root
          );
        } else {
          const splitLeaf = getNodeAtDoc(tx.getValue(), pt.path, root);
          if (
            splitLeaf &&
            isTextNode(splitLeaf) &&
            splitLeaf.text[pt.offset] === '\n'
          ) {
            tx.deleteText(pt.path, pt.offset, 1, root);
          }
          tx.splitNode(pt.path, pt.offset, undefined, root);
        }
        const nextBlockPath = nextSiblingPath(blockPath);
        const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, root);
        let carriedMarks: Record<string, unknown> | null =
          storedMarksBeforeEnter !== null
            ? { ...storedMarksBeforeEnter }
            : null;
        if (nextBlock && isElementNode(nextBlock)) {
          const isNextEmpty =
            nextBlock.children.length === 0 ||
            (nextBlock.children.length === 1 &&
              isTextNode(nextBlock.children[0]) &&
              nextBlock.children[0].text.length === 0);
          if (nextBlock.children.length === 0) {
            tx.insertNodes(nextBlockPath, 0, [{ text: '' }], root);
          } else if (isNextEmpty && isTextNode(nextBlock.children[0])) {
            const emptyLeaf = nextBlock.children[0];
            const leafMarks: Record<string, unknown> = {};
            const clearPatch: Record<string, unknown> = {};
            let hasLeafMarks = false;
            for (const [k, v] of Object.entries(emptyLeaf)) {
              if (k !== 'text' && v !== undefined && v !== false) {
                clearPatch[k] = undefined;
                if (!isNonInclusiveMarkRich(editor, k)) leafMarks[k] = v;
                hasLeafMarks = true;
              }
            }
            if (hasLeafMarks) {
              tx.setLeafMarks([...nextBlockPath, 0], clearPatch, root);
              if (carriedMarks === null && Object.keys(leafMarks).length > 0) {
                carriedMarks = leafMarks;
              }
            }
          }
          if (isNextEmpty && nextBlock.type === 'heading') {
            tx.setNodeProps(
              nextBlockPath,
              { level: undefined, type: 'paragraph' },
              root
            );
          }
        }
        commitCollapsedSelection(tx, {
          offset: 0,
          path: [...nextBlockPath, 0],
        });
        if (carriedMarks !== null) tx.setStoredMarks(carriedMarks);
      }, 'input:insertParagraph');
      scheduleCaretReveal();
      maybeScrollForSoftKeyboard();
      return res;
    };
    if (hasCmdMw('insertBreak')) {
      runCmdMw('insertBreak', {}, runDefaultInsertParagraph);
    } else runDefaultInsertParagraph();
  };

const deleteVoidPathsRich: DomRichFeaturesModule['deleteVoidPathsRich'] = (
  ctx,
  paths,
  forward,
  origin
) => {
  const {
    commitCollapsedSelection,
    editor,
    findFirstLeafPath,
    findLastLeafPoint,
    getDefaultParagraphType,
    hasEqualTextMarks,
    isInlineTypeName,
    isSchemaInline,
    readNode,
    root,
    runTx,
  } = ctx;
  const rawValid = paths
    .filter((p) => p.length > 0 && readNode(p) !== null)
    .sort((a, b) => {
      const len = Math.min(a.length, b.length);
      for (let i = 0; i < len; i += 1) {
        if (a[i] !== b[i]) return a[i] - b[i];
      }
      return a.length - b.length;
    });
  const deduped: Path[] = [];
  for (const p of rawValid) {
    const prev = deduped.at(-1);
    if (
      prev &&
      prev.length <= p.length &&
      prev.every((seg, i) => p[i] === seg)
    ) {
      continue;
    }
    deduped.push(p);
  }
  const validPaths = deduped.reverse();
  if (validPaths.length === 0) return false;
  const removedWereBlocks = new Map<string, boolean>();
  const affectedParentPaths: Path[] = [];
  const seenParents = new Set<string>();
  for (const p of validPaths) {
    const node = readNode(p);
    const pParent = p.slice(0, -1);
    const pKey = pParent.join(',');
    if (!seenParents.has(pKey)) {
      seenParents.add(pKey);
      affectedParentPaths.push(pParent);
    }
    if (
      node &&
      isElementNode(node) &&
      !isInlineTypeName(node.type, isSchemaInline)
    ) {
      removedWereBlocks.set(pKey, true);
    }
  }
  const defaultParaType = getDefaultParagraphType();
  const committed = runTx((tx) => {
    let lastParentPath: Path = [];
    let lastIdx = 0;
    for (const p of validPaths) {
      const parentPath = p.slice(0, -1);
      const idx = p.at(-1) ?? 0;
      tx.removeNodes(parentPath, idx, 1, root);
      lastParentPath = parentPath;
      lastIdx = idx;
    }
    const val = tx.getValue();
    const rootNodes = root
      ? val.roots && Object.hasOwn(val.roots, root)
        ? val.roots[root]
        : []
      : val.children;
    if (lastParentPath.length === 0) {
      if (rootNodes.length === 0) {
        if ((editor.kit.hookMask & 4) === 0) {
          tx.insertNodes(
            [],
            0,
            [{ children: [{ text: '' }], type: defaultParaType }],
            root
          );
        }
        commitCollapsedSelection(tx, { offset: 0, path: [0, 0] });
      } else if (!forward && lastIdx > 0) {
        const prevIdx = Math.min(lastIdx - 1, rootNodes.length - 1);
        commitCollapsedSelection(
          tx,
          findLastLeafPoint(rootNodes[prevIdx], [prevIdx])
        );
      } else {
        const nextIdx = Math.min(lastIdx, rootNodes.length - 1);
        const nextBlock = rootNodes[nextIdx];
        commitCollapsedSelection(tx, {
          offset: 0,
          path: isElementNode(nextBlock)
            ? findFirstLeafPath(nextBlock.children, [nextIdx])
            : [nextIdx],
        });
      }
      return;
    }
    for (const affParent of affectedParentPaths) {
      if (affParent.length === 0) continue;
      const containerNode = getNodeAtDoc(tx.getValue(), affParent, root);
      if (
        containerNode &&
        isElementNode(containerNode) &&
        containerNode.children.length === 0
      ) {
        tx.insertNodes(
          affParent,
          0,
          removedWereBlocks.get(affParent.join(',')) === true
            ? [{ children: [{ text: '' }], type: defaultParaType }]
            : [{ text: '' }],
          root
        );
      }
    }
    const parentAfter = getNodeAtDoc(tx.getValue(), lastParentPath, root);
    if (parentAfter && isElementNode(parentAfter)) {
      const deletedInline =
        removedWereBlocks.get(lastParentPath.join(',')) !== true;
      if (
        deletedInline &&
        lastIdx > 0 &&
        lastIdx < parentAfter.children.length
      ) {
        const prevSib = parentAfter.children[lastIdx - 1];
        const nextSib = parentAfter.children[lastIdx];
        if (
          isTextNode(prevSib) &&
          isTextNode(nextSib) &&
          hasEqualTextMarks(prevSib, nextSib)
        ) {
          const joinOffset = prevSib.text.length;
          if (nextSib.text.length > 0) {
            tx.insertText(
              [...lastParentPath, lastIdx - 1],
              joinOffset,
              nextSib.text,
              root
            );
          }
          tx.removeNodes(lastParentPath, lastIdx, 1, root);
          commitCollapsedSelection(tx, {
            offset: joinOffset,
            path: [...lastParentPath, lastIdx - 1],
          });
          return;
        }
      }
      if (
        !forward &&
        lastIdx > 0 &&
        lastIdx - 1 < parentAfter.children.length
      ) {
        const prevIdx = lastIdx - 1;
        commitCollapsedSelection(
          tx,
          findLastLeafPoint(parentAfter.children[prevIdx], [
            ...lastParentPath,
            prevIdx,
          ])
        );
      } else if (lastIdx < parentAfter.children.length) {
        const atSib = parentAfter.children[lastIdx];
        commitCollapsedSelection(
          tx,
          isTextNode(atSib)
            ? { offset: 0, path: [...lastParentPath, lastIdx] }
            : {
                offset: 0,
                path: findFirstLeafPath(atSib.children, [
                  ...lastParentPath,
                  lastIdx,
                ]),
              }
        );
      } else if (parentAfter.children.length > 0) {
        const prevIdx = parentAfter.children.length - 1;
        commitCollapsedSelection(
          tx,
          findLastLeafPoint(parentAfter.children[prevIdx], [
            ...lastParentPath,
            prevIdx,
          ])
        );
      }
    }
  }, origin);
  return committed !== null;
};

const handleBeforeInputWordLineDeleteRich: DomRichFeaturesModule['handleBeforeInputWordLineDeleteRich'] =
  (
    ctx,
    event,
    inputType,
    activeSel,
    isRange,
    beforeInputTargetRange,
    runWithDeleteMw,
    deleteLineForwardAt,
    handleLineBackwardDelete
  ) => {
    const {
      comparePoints,
      deleteRangeTx,
      deleteTextTx,
      editor,
      getActiveTextPoint,
      markBeforeInputHandled,
      readNode,
      resolveBlockPathForPoint,
      root,
    } = ctx;
    // native-override: execute rich word/line deletion through model transaction instead of DOM
    event.preventDefault();
    const origin = `input:${inputType}`;
    const isForward =
      inputType === 'deleteWordForward' ||
      inputType === 'deleteSoftLineForward' ||
      inputType === 'deleteHardLineForward';
    const isLineForward =
      inputType === 'deleteSoftLineForward' ||
      inputType === 'deleteHardLineForward';
    const isLineBackward =
      inputType === 'deleteSoftLineBackward' ||
      inputType === 'deleteHardLineBackward';
    const isCollapsed = (sel: TextSelection) =>
      pathEquals(sel.anchor.path, sel.focus.path) &&
      sel.anchor.offset === sel.focus.offset;
    const runDefault = () => {
      if (isRange && activeSel) {
        deleteRangeTx(activeSel, origin);
        return;
      }
      if (inputType === 'deleteByCut') return;
      if (beforeInputTargetRange && !isCollapsed(beforeInputTargetRange)) {
        const [from, to] =
          comparePoints(
            beforeInputTargetRange.anchor,
            beforeInputTargetRange.focus
          ) <= 0
            ? [beforeInputTargetRange.anchor, beforeInputTargetRange.focus]
            : [beforeInputTargetRange.focus, beforeInputTargetRange.anchor];
        if (pathEquals(from.path, to.path)) {
          const delLen = to.offset - from.offset;
          const leaf = isLineBackward ? readNode(from.path) : null;
          const crossesSoftBreak =
            isLineBackward &&
            leaf !== null &&
            isTextNode(leaf) &&
            delLen > 1 &&
            leaf.text.slice(from.offset, to.offset).includes('\n');
          if (delLen > 0 && !crossesSoftBreak) {
            deleteTextTx(
              from.path,
              from.offset,
              delLen,
              from,
              origin,
              inputType === 'deleteWordBackward'
            );
            return;
          }
        } else if (
          pathEquals(
            resolveBlockPathForPoint(from),
            resolveBlockPathForPoint(to)
          )
        ) {
          const hasNewline = (nodes: readonly Descendant[]): boolean =>
            nodes.some((n) =>
              isTextNode(n) ? n.text.includes('\n') : hasNewline(n.children)
            );
          if (
            !isLineBackward ||
            !hasNewline(
              extractSlice(editor.read.children(root), from, to).fragment
            )
          ) {
            deleteRangeTx(beforeInputTargetRange, origin);
            return;
          }
        }
      }
      const pt = getActiveTextPoint();
      if (!pt) return;
      if (isForward) {
        if (isLineForward) {
          deleteLineForwardAt(pt, origin, true);
          return;
        }
        const leaf = readNode(pt.path);
        if (!leaf || !isTextNode(leaf) || pt.offset >= leaf.text.length) return;
        let endOff = pt.offset;
        while (endOff < leaf.text.length && /\s/.test(leaf.text[endOff])) {
          endOff += 1;
        }
        while (endOff < leaf.text.length && !/\s/.test(leaf.text[endOff])) {
          endOff += 1;
        }
        if (endOff > pt.offset) {
          deleteTextTx(
            pt.path,
            pt.offset,
            endOff - pt.offset,
            pt,
            origin,
            false
          );
        }
        return;
      }
      if (isLineBackward) {
        handleLineBackwardDelete(origin, activeSel, isRange);
        return;
      }
      const leaf = readNode(pt.path);
      if (!leaf || !isTextNode(leaf) || pt.offset <= 0) return;
      let startOff = pt.offset;
      while (startOff > 0 && /\s/.test(leaf.text[startOff - 1])) startOff -= 1;
      while (startOff > 0 && !/\s/.test(leaf.text[startOff - 1])) startOff -= 1;
      if (pt.offset > startOff) {
        deleteTextTx(
          pt.path,
          startOff,
          pt.offset - startOff,
          { offset: startOff, path: pt.path },
          origin,
          inputType === 'deleteWordBackward'
        );
      }
    };
    markBeforeInputHandled();
    if (inputType !== 'deleteByCut') {
      runWithDeleteMw(
        isForward ? 'forward' : 'backward',
        isLineForward || isLineBackward ? 'line' : 'word',
        origin,
        false,
        runDefault
      );
    } else {
      runDefault();
    }
  };

const collectReferencedRootsRich: DomRichFeaturesModule['collectReferencedRootsRich'] =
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

const isForeignWidgetClipboardTargetRich: DomRichFeaturesModule['isForeignWidgetClipboardTargetRich'] =
  (ctx, target, surfaceEntry) => {
    const FORM_TAGS_LOCAL = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
    if (
      surfaceEntry.kind === 'foreign-widget' &&
      !ctx.isInsideNestedEditorRoot(ctx.editable, target) &&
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
            (rawSel.kind === 'text' && !ctx.isCollapsedSelection(rawSel)))
        ) {
          return false;
        }
      }
    }
    return true;
  };

const extractCollapsedVoidCopySliceRich: DomRichFeaturesModule['extractCollapsedVoidCopySliceRich'] =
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
    const content = [ctx.stripReviewMarks(wrapped)];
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

const ensureMixedEmptyTextSpacersRich: DomRichFeaturesModule['ensureMixedEmptyTextSpacersRich'] =
  (domEl, modelNode, resolveKey, h) => {
    const {
      ATTR_FOREIGN,
      createEmptyZeroWidthTextSpan,
      getDirectEditorElements,
      hasAttr,
      insertBeforeOrAppend,
      isNonLeafChromeNode,
    } = h;
    if (
      !isElementNode(modelNode) ||
      modelNode.children.length <= 1 ||
      hasAttr(domEl, 'data-editor-void') ||
      hasAttr(domEl, ATTR_FOREIGN)
    ) {
      return;
    }
    let hasElement = false;
    let hasEmptyText = false;
    for (const ch of modelNode.children) {
      if (isElementNode(ch)) hasElement = true;
      else if (ch.text.length === 0) hasEmptyText = true;
    }
    const container = getContentContainer(domEl);
    if (hasElement && hasEmptyText) {
      const doc = domEl.ownerDocument;
      const directEls = getDirectEditorElements(container);
      const modelSegments: TextNode[][] = [[]];
      const modelElems: ElementNode[] = [];
      for (const ch of modelNode.children) {
        if (isElementNode(ch)) {
          modelElems.push(ch);
          modelSegments.push([]);
        } else {
          modelSegments.at(-1)?.push(ch);
        }
      }
      if (directEls.length === modelElems.length) {
        for (let segIdx = 0; segIdx < modelSegments.length; segIdx += 1) {
          const segLeaves = modelSegments[segIdx];
          if (!segLeaves.some((l) => l.text.length === 0)) continue;
          const prevEl = segIdx > 0 ? directEls[segIdx - 1] : null;
          const nextEl = segIdx < directEls.length ? directEls[segIdx] : null;
          const segDomNodes: ChildNode[] = [];
          for (
            let cur: ChildNode | null = prevEl
              ? prevEl.nextSibling
              : container.firstChild;
            cur && cur !== nextEl;
            cur = cur.nextSibling
          ) {
            if (cur.nodeType === 3) segDomNodes.push(cur);
            else if (cur.nodeType === 1 && !isNonLeafChromeNode(cur)) {
              segDomNodes.push(cur);
            }
          }
          if (segDomNodes.length === 0) {
            for (const leaf of segLeaves) {
              if (leaf.text.length === 0) {
                insertBeforeOrAppend(
                  container,
                  createEmptyZeroWidthTextSpan(doc, leaf, resolveKey),
                  nextEl
                );
              }
            }
          } else if (segDomNodes.length < segLeaves.length) {
            let domCursor = 0;
            for (const leaf of segLeaves) {
              if (leaf.text.length === 0) {
                const curDom = segDomNodes[domCursor] ?? null;
                const isExistingZw =
                  curDom?.nodeType === 1 &&
                  Boolean(
                    (curDom as HTMLElement).querySelector(
                      '[data-editor-zero-width]'
                    )
                  );
                if (isExistingZw) domCursor += 1;
                else {
                  insertBeforeOrAppend(
                    container,
                    createEmptyZeroWidthTextSpan(doc, leaf, resolveKey),
                    curDom ?? nextEl
                  );
                }
              } else {
                domCursor += 1;
              }
            }
          }
        }
      }
    }
    if (hasElement) {
      const directChildEls = collectDirectChildElements(container, domEl);
      let elemOrd = 0;
      for (const ch of modelNode.children) {
        if (!isElementNode(ch)) continue;
        const childDom = directChildEls[elemOrd];
        elemOrd += 1;
        if (childDom) {
          ensureMixedEmptyTextSpacersRich(childDom, ch, resolveKey, h);
        }
      }
    }
  };

const handlePointerUpDocRich: DomRichFeaturesModule['handlePointerUpDocRich'] =
  (ctx, rawEvent, state) => {
    const { compLease, editable, onSelectionChange, ps } = ctx;
    state.stopDragAutoScroll();
    const wasMarqueeDrag =
      ps.sawMarqueeDuringPointer ||
      editable.hasAttribute('data-editor-marquee-active');
    ps.sawMarqueeDuringPointer = false;
    const pendingInlineVoid = state.takePendingInlineVoid();
    if (pendingInlineVoid) {
      handleDraggableInlineVoidPointerUp(
        ctx,
        pendingInlineVoid,
        state.hasActiveDrag(),
        state.resolveVoidElementPath
      );
      return;
    }
    const pendingPadding = state.takePendingPadding();
    if (
      pendingPadding?.eligible &&
      handleBottomPaddingPointerUp(
        ctx,
        rawEvent,
        pendingPadding,
        wasMarqueeDrag
      )
    ) {
      return;
    }
    const wasPointerDownInEditable = ps.pointerDownInEditable;
    const wasPointerDownSelectedObject = ps.pointerDownSelectedObject;
    const wasShiftPointerDown = ps.pointerDownShiftKey;
    const isTouchUp =
      ps.touchPointerDownInEditable ||
      (rawEvent as PointerEvent).pointerType === 'touch';
    if (
      !wasMarqueeDrag &&
      ps.pointerDownInEditable &&
      ps.pointerDownDragAnchor
    ) {
      extendDragOntoBlockVoid(ctx, rawEvent);
    }
    ps.pointerDownInEditable = false;
    ps.pointerDownSelectedObject = false;
    ps.objectSelectPointerEvent = null;
    ps.pointerDownShiftKey = false;
    ps.pointerDownInDoc = false;
    ps.pointerAnchorMemberIdx = null;
    ps.pointerDownTableAnchor = null;
    ps.pointerDownDragAnchor = null;
    if (isTouchUp) {
      if (ps.touchPointerResetTimer !== null) {
        clearTimeout(ps.touchPointerResetTimer);
      }
      ps.touchPointerResetTimer = setTimeout(() => {
        ps.touchPointerResetTimer = null;
        ps.touchPointerDownInEditable = false;
      }, 50);
    } else {
      ps.touchPointerDownInEditable = false;
    }
    if (
      !wasMarqueeDrag &&
      wasPointerDownInEditable &&
      !wasPointerDownSelectedObject &&
      !isTouchUp &&
      !compLease.active
    ) {
      const upEv = rawEvent as MouseEvent;
      if (
        ps.hasDragClientPos &&
        typeof upEv.clientX === 'number' &&
        typeof upEv.clientY === 'number' &&
        (upEv.clientX !== 0 || upEv.clientY !== 0)
      ) {
        ps.lastDragClientX = upEv.clientX;
        ps.lastDragClientY = upEv.clientY;
      }
      ps.allowVirtualizedPointerUp = !wasShiftPointerDown;
      if (ps.pointerUpSelectionSyncTimer !== null) {
        clearTimeout(ps.pointerUpSelectionSyncTimer);
        ps.pointerUpSelectionSyncTimer = null;
      }
      ps.pointerUpSelectionSync = true;
      try {
        onSelectionChange();
      } finally {
        ps.pointerUpSelectionSyncTimer = setTimeout(() => {
          ps.pointerUpSelectionSyncTimer = null;
          ps.pointerUpSelectionSync = false;
          ps.allowVirtualizedPointerUp = false;
          ps.hasDragClientPos = false;
        }, 50);
      }
    } else if (
      rawEvent.type === 'mouseup' &&
      ps.pointerUpSelectionSyncTimer !== null &&
      !wasMarqueeDrag &&
      !compLease.active
    ) {
      onSelectionChange();
    } else {
      ps.allowVirtualizedPointerUp = false;
      ps.hasDragClientPos = false;
    }
  };

const resolveRangeToDOMRich: DomRichFeaturesModule['resolveRangeToDOMRich'] = (
  ctx,
  range
) => {
  const {
    doc,
    findViewForRoot,
    hasKeys,
    mountedViewEntry,
    normalizeTargetRoot,
    resolvePointToDOM,
    root,
  } = ctx;
  const rangeObj = range as Record<string, any> | null | undefined;
  if (!rangeObj || !hasKeys(rangeObj, 'anchor', 'focus')) return null;
  if (
    !hasKeys(rangeObj.anchor, 'path', 'offset') ||
    !hasKeys(rangeObj.focus, 'path', 'offset')
  ) {
    return null;
  }
  const aPt = rangeObj.anchor as unknown as Point;
  const fPt = rangeObj.focus as unknown as Point;
  const targetRoot = normalizeTargetRoot(
    (range as { readonly root?: unknown }).root ?? aPt.root ?? fPt.root
  );
  if (targetRoot !== root) {
    const targetView = findViewForRoot(targetRoot);
    if (targetView && targetView !== mountedViewEntry) {
      return targetView.resolveDOMRange?.(range) ?? null;
    }
    return null;
  }
  const len = Math.min(aPt.path.length, fPt.path.length);
  let cmp = 0;
  for (let i = 0; i < len; i += 1) {
    if (aPt.path[i] !== fPt.path[i]) {
      cmp = aPt.path[i] - fPt.path[i];
      break;
    }
  }
  if (cmp === 0) {
    cmp = aPt.path.length - fPt.path.length || aPt.offset - fPt.offset;
  }
  const collapsed = cmp === 0;
  const [startPt, endPt] = cmp <= 0 ? [aPt, fPt] : [fPt, aPt];
  const start = resolvePointToDOM(
    targetRoot !== undefined && startPt.root === undefined
      ? { ...startPt, root: targetRoot }
      : startPt,
    !collapsed
  );
  const end = resolvePointToDOM(
    targetRoot !== undefined && endPt.root === undefined
      ? { ...endPt, root: targetRoot }
      : endPt,
    false
  );
  if (!start || !end) return null;
  try {
    const domRange = doc.createRange();
    domRange.setStart(start.node, start.offset);
    domRange.setEnd(end.node, end.offset);
    return domRange;
  } catch {
    return null;
  }
};

const resolveRangeRich: DomRichFeaturesModule['resolveRangeRich'] = (
  ctx,
  domRange,
  opts
) => {
  const { resolveDomEndpoint, root } = ctx;
  if (!domRange || typeof domRange !== 'object') return null;
  const exactMatch = opts?.exactMatch;
  const buildRange = (a: Point | null, f: Point | null) =>
    a && f
      ? {
          anchor: a,
          focus: f,
          kind: 'text' as const,
          ...(root !== undefined ? { root } : {}),
        }
      : null;
  if ('anchorNode' in domRange && 'focusNode' in domRange) {
    const sel = domRange as globalThis.Selection;
    if (sel.anchorNode && sel.focusNode) {
      const resolved = buildRange(
        resolveDomEndpoint(sel.anchorNode, sel.anchorOffset, exactMatch),
        resolveDomEndpoint(sel.focusNode, sel.focusOffset, exactMatch)
      );
      if (resolved) return resolved;
    }
    if (sel.rangeCount > 0) {
      try {
        const r = readDOMSelectionRange(sel);
        if (!r) return null;
        return buildRange(
          resolveDomEndpoint(r.startContainer, r.startOffset, exactMatch),
          resolveDomEndpoint(r.endContainer, r.endOffset, exactMatch)
        );
      } catch {
        return null;
      }
    }
    return null;
  }
  const r = domRange as Range;
  return buildRange(
    resolveDomEndpoint(r.startContainer, r.startOffset, exactMatch),
    resolveDomEndpoint(r.endContainer, r.endOffset, exactMatch)
  );
};

const resolveRangeRectRich: DomRichFeaturesModule['resolveRangeRectRich'] = (
  ctx,
  range
) => {
  const domRange =
    range && typeof (range as Range).getBoundingClientRect === 'function'
      ? (range as Range)
      : ctx.resolveRangeToDOM(range);
  if (!domRange) return null;
  const isUsable = (rect: DOMRect | null | undefined): rect is DOMRect =>
    Boolean(
      rect &&
      Number.isFinite(rect.left) &&
      Number.isFinite(rect.top) &&
      Number.isFinite(rect.right) &&
      Number.isFinite(rect.bottom) &&
      (rect.width > 0 || rect.height > 0)
    );
  if (typeof domRange.getClientRects === 'function') {
    for (const rect of Array.from(domRange.getClientRects()) as DOMRect[]) {
      if (isUsable(rect)) return rect;
    }
  }
  const boundingRect = domRange.getBoundingClientRect?.();
  return isUsable(boundingRect) ? boundingRect : null;
};

const resolveActiveViewForSameRootRich: DomRichFeaturesModule['resolveActiveViewForSameRootRich'] =
  (ctx) => {
    const {
      doc,
      editor,
      getLastFocusedViewForEditor,
      getMountedViewsForEditor,
      mountedViewEntry,
      root,
    } = ctx;
    const sameRootViews = getMountedViewsForEditor(editor).filter(
      (v: any) =>
        v.editor === editor && v.root === root && v.editable.isConnected
    );
    if (sameRootViews.length <= 1) return mountedViewEntry;
    const active = getDeepestActiveElement(doc);
    if (active) {
      const directHit = sameRootViews.find(
        (v: any) => v.editable === active || v.editable.contains(active)
      );
      if (directHit) return directHit;
      let cur: Element | null = active;
      while (cur) {
        let match: any = null;
        let count = 0;
        for (const v of sameRootViews) {
          if (cur.contains(v.editable)) {
            match = v;
            count += 1;
            if (count > 1) break;
          }
        }
        if (count === 1 && match) return match;
        if (count > 1) break;
        cur = cur.parentElement;
      }
    }
    const lastFocused = getLastFocusedViewForEditor(editor);
    return lastFocused && sameRootViews.includes(lastFocused)
      ? lastFocused
      : mountedViewEntry;
  };

const deferTrustedPasteToBeforeInputRich: DomRichFeaturesModule['deferTrustedPasteToBeforeInputRich'] =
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

const findDOMNodeInViewRich: DomRichFeaturesModule['findDOMNodeInViewRich'] = (
  editor,
  view,
  target
) => {
  const viewRoot = view.root;
  const keyStr =
    typeof target === 'string' || typeof target === 'number'
      ? String(target)
      : null;
  if (keyStr !== null) {
    const directEl =
      view.editable.querySelector(
        `[data-editor-node-key="${keyStr}"],[data-node-key="${keyStr}"]`
      ) ?? view.editable.querySelector(`[data-widget-key="${keyStr}"]`);
    if (directEl) return directEl as HTMLElement;
  }
  const resolvedEntry =
    keyStr !== null
      ? editor.read.nodes.get(
          target as any,
          viewRoot !== undefined ? { root: viewRoot } : undefined
        )
      : null;
  const p = Array.isArray(target)
    ? (target as Path)
    : resolvedEntry
      ? resolvedEntry[1]
      : target && typeof target === 'object'
        ? editor.read.nodes.path(target as Descendant, viewRoot)
        : null;
  if (!p?.length) return null;
  const node = editor.read.node(p, viewRoot);
  if (!node) return null;
  if (resolvedEntry && node !== resolvedEntry[0]) return null;
  if (
    target &&
    typeof target === 'object' &&
    !Array.isArray(target) &&
    node !== target
  ) {
    return null;
  }
  const blockEl = view.getBlockElement(p[0]);
  if (!blockEl) return null;
  const esc = (s: string) =>
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(s)
      : s.replace(/["\\]/g, '\\$&');
  if (p.length === 1) {
    const wKey = blockEl.getAttribute('data-widget-key');
    if (wKey && !blockEl.hasAttribute('data-editor-node-key')) {
      const safeKey = esc(wKey);
      const inner = blockEl.querySelector(
        `[data-editor-node="element"][data-editor-node-key="${safeKey}"],[data-editor-node-key="${safeKey}"],[data-node-key="${safeKey}"]`
      );
      if (inner) return inner as HTMLElement;
    }
    return blockEl;
  }
  const key = editor.read.key(node, viewRoot);
  if (key !== null) {
    const safeKey = esc(String(key));
    const direct = blockEl.querySelector(
      `[data-editor-node-key="${safeKey}"],[data-node-key="${safeKey}"]`
    );
    if (direct) return direct as HTMLElement;
    const widgetEl = blockEl.querySelector(`[data-widget-key="${safeKey}"]`);
    if (widgetEl) {
      return (
        (widgetEl.querySelector(
          '[data-editor-node="element"]'
        ) as HTMLElement | null) ?? (widgetEl as HTMLElement)
      );
    }
  }
  return blockEl;
};

const handleDragOverTextRich: DomRichFeaturesModule['handleDragOverTextRich'] =
  (ctx, rawEvent, h) => {
    if (ctx.isReadOnly()) return;
    const event = rawEvent as DragEvent;
    const activeSession = h.readMatchingDragSession(
      ctx.doc,
      event.dataTransfer
    );
    const enclosingVoidEl = h.findEnclosingVoidEl(rawEvent.target);
    if (
      activeSession?.kind !== 'inline-void' &&
      !enclosingVoidEl &&
      ctx.isForeignClipboardTarget(rawEvent.target)
    ) {
      return;
    }
    h.recordDragOverCoordinates(ctx.doc, event);
    if (activeSession?.kind === 'block') {
      h.clearDropCursor();
      return;
    }
    const activeVoidBlockDrag = h.getActiveVoidBlockDrag();
    if (activeVoidBlockDrag) {
      if (
        !ctx.isSessionBound(
          activeVoidBlockDrag.boundSession,
          activeVoidBlockDrag.boundEpoch
        )
      ) {
        h.clearActiveVoidBlockDrag();
        h.clearDropCursor();
        return;
      }
      const targetNode =
        rawEvent.target instanceof Node ? rawEvent.target : null;
      const blockEl = targetNode
        ? ctx.findEnclosingBlockEl(
            ctx.editable,
            targetNode,
            ctx.getSelectionHintIdx()
          )
        : null;
      const cursorTarget = enclosingVoidEl ?? blockEl;
      if (cursorTarget) {
        // native-override: allow drop over void or block target and render custom drop cursor
        event.preventDefault();
        h.updateDropCursor(cursorTarget, event.clientX, event.clientY);
      }
      return;
    }
    if (
      activeSession &&
      (activeSession.kind === 'inline-void' || activeSession.kind === 'text')
    ) {
      if (
        activeSession.kind !== 'inline-void' &&
        !enclosingVoidEl &&
        ctx.isForeignClipboardTarget(rawEvent.target)
      ) {
        return;
      }
      // native-override: allow dropping active inline-void or text drag session inside editable
      event.preventDefault();
      h.setDropEffectSafe(event);
      if (enclosingVoidEl) {
        h.updateDropCursor(enclosingVoidEl, event.clientX, event.clientY);
      }
      return;
    }
    const activeTextDrag = h.getActiveTextDrag();
    if (activeTextDrag) {
      if (
        !ctx.isSessionBound(
          activeTextDrag.boundSession,
          activeTextDrag.boundEpoch
        )
      ) {
        h.clearActiveTextDrag();
        return;
      }
      if (ctx.isForeignClipboardTarget(rawEvent.target)) return;
      // native-override: allow drop target during active bound editor text drag
      event.preventDefault();
      h.setDropEffectSafe(event);
      return;
    }
    if (enclosingVoidEl) {
      // native-override: allow drop over void block target and render drop indicator cursor
      event.preventDefault();
      h.updateDropCursor(enclosingVoidEl, event.clientX, event.clientY);
      return;
    }
    const types = new Set(Array.from(event.dataTransfer?.types ?? []));
    if (
      (types.has('application/x-editor-fragment') ||
        types.has('text/html') ||
        types.has('text/plain') ||
        types.has('text/uri-list') ||
        types.has('Files')) &&
      !ctx.isForeignClipboardTarget(rawEvent.target)
    ) {
      // native-override: allow dropping supported clipboard text, HTML, URLs, fragments, or files
      event.preventDefault();
    }
  };

const handleDropTextRich: DomRichFeaturesModule['handleDropTextRich'] = (
  ctx,
  rawEvent,
  h
) => {
  h.clearDropCursor();
  const event = rawEvent as DragEvent;
  if (event.defaultPrevented) return;
  const activeSession = h.readMatchingDragSession(ctx.doc, event.dataTransfer);
  if (activeSession?.kind === 'block') return;
  try {
    const rawBlockIdx =
      event.dataTransfer?.getData('application/x-editor-block-index') ?? '';
    if (rawBlockIdx && /^\d+$/.test(rawBlockIdx)) return;
  } catch {
    // Ignore
  }
  const coords = h.resolveDropCoordinates(ctx.doc, ctx.editable, event);
  const voidDrag = h.takeActiveVoidBlockDrag();
  if (voidDrag) {
    handleVoidBlockDrop(
      h.getRichDragDropCtx(),
      rawEvent,
      event,
      voidDrag,
      coords
    );
    return;
  }
  if (activeSession?.kind === 'inline-void') {
    handleInlineVoidDrop(
      h.getRichDragDropCtx(),
      rawEvent,
      event,
      activeSession,
      coords
    );
    return;
  }
  if (activeSession?.kind === 'text') {
    const isSameEditorSameRoot =
      activeSession.sourceEditor === ctx.editor &&
      activeSession.sourceRoot === ctx.root &&
      !isCopyModifierActive(ctx.doc, event);
    const dropPt = h.resolveCaretPointFromCoords(
      coords.clientX,
      coords.clientY
    );
    h.clearActiveTextDrag();
    if (
      ctx.isReadOnly() ||
      ctx.isForeignClipboardTarget(rawEvent.target) ||
      !dropPt
    ) {
      endActiveDragSession(ctx.doc);
      return;
    }
    if (isSameEditorSameRoot && activeSession.textRange) {
      const { from, to } = activeSession.textRange;
      const dt = event.dataTransfer;
      const draggedSlice =
        activeSession.slicePayload ??
        ctx.decodeBuiltInClipboardSlice(dt, activeSession.html ?? '') ??
        (activeSession.fragment
          ? ctx.decodeBuiltInClipboardSlicePayload(activeSession.fragment)
          : null);
      endActiveDragSession(ctx.doc);
      // native-override: relocate same-editor dragged text through model transaction instead of DOM
      event.preventDefault();
      h.relocateDraggedText(
        from,
        to,
        dropPt,
        draggedSlice,
        dt?.getData('text/plain') || activeSession.plainText
      );
      return;
    }
    // native-override: insert dropped cross-editor text drag payload via model transaction
    event.preventDefault();
    const dt = event.dataTransfer;
    endActiveDragSession(ctx.doc);
    if (h.insertDroppedFragmentOrText(dt, dropPt)) return;
    if (activeSession.plainText) {
      h.insertPlainTextAtDrop(dropPt, activeSession.plainText);
    }
    return;
  }
  const drag = h.takeActiveTextDrag();
  if (drag) {
    if (
      ctx.isReadOnly() ||
      ctx.isForeignClipboardTarget(rawEvent.target) ||
      !ctx.isSessionBound(drag.boundSession, drag.boundEpoch)
    ) {
      return;
    }
    const dropPt = h.resolveCaretPointFromCoords(
      coords.clientX,
      coords.clientY
    );
    if (!dropPt) return;
    // native-override: relocate bound dragged text range via model transaction instead of DOM
    event.preventDefault();
    h.relocateDraggedText(
      drag.from,
      drag.to,
      dropPt,
      drag.slicePayload ??
        ctx.decodeBuiltInClipboardSlice(event.dataTransfer, ''),
      event.dataTransfer?.getData('text/plain') || drag.text
    );
    return;
  }
  if (ctx.isReadOnly() || ctx.isForeignClipboardTarget(rawEvent.target)) return;
  const droppedFiles = event.dataTransfer?.files;
  if (droppedFiles && droppedFiles.length > 0) {
    handleDroppedFilesUpload(
      h.getRichDragDropCtx(),
      rawEvent,
      event,
      coords,
      droppedFiles
    );
    return;
  }
  const dropPt = h.resolveCaretPointFromCoords(coords.clientX, coords.clientY);
  if (dropPt && h.insertDroppedFragmentOrText(event.dataTransfer, dropPt)) {
    // native-override: prevent native browser drop after inserting fragment or text into model
    event.preventDefault();
  }
};

const isKeyUpNavKeyRich = (k: string): boolean =>
  k === 'Home' || k === 'End' || k.startsWith('Arrow') || k.startsWith('Page');

const handleKeyUpEditableRich: DomRichFeaturesModule['handleKeyUpEditableRich'] =
  (ctx, rawEvent) => {
    const {
      editable,
      editor,
      getDomSel,
      hasActiveProjectedViewSelection,
      inEditable,
      isForeign,
      ps,
      root,
    } = ctx;
    ps.pendingKeyNavClamp = null;
    const { key } = rawEvent as KeyboardEvent;
    const curRawSel = editor.read.selection();
    const curRawSelKind = curRawSel?.kind;
    if (
      !ctx.compLease.active &&
      (curRawSelKind === 'grid' || curRawSelKind === 'node')
    ) {
      const rawSelRoot = (curRawSel as { readonly root?: string }).root;
      if ((rawSelRoot === 'main' ? undefined : rawSelRoot) === root) {
        const domSel = getDomSel();
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          domSel.isCollapsed &&
          domSel.anchorNode &&
          inEditable(domSel.anchorNode) &&
          !ctx.isInsideNestedEditorRoot(editable, domSel.anchorNode) &&
          !isForeign(domSel.anchorNode)
        ) {
          ps.suppressSelectionSync = true;
          try {
            clearDOMSelection(domSel);
            ctx.setCachedDomSel(null, 0, null, 0);
          } finally {
            ps.suppressSelectionSync = false;
          }
        }
      }
    }
    if (
      isKeyUpNavKeyRich(key) &&
      !ctx.compLease.active &&
      curRawSelKind !== 'grid' &&
      curRawSelKind !== 'node' &&
      !hasActiveProjectedViewSelection() &&
      !ctx.hasExternalTextHeldSelection() &&
      !ctx.hasUnmountedVirtualizedSelection()
    ) {
      const domSel = getDomSel();
      const cached = ctx.getCachedDomSel();
      if (
        !ctx.shouldGuardProjectedSelection(domSel) &&
        domSel?.anchorNode &&
        domSel.focusNode &&
        inEditable(domSel.anchorNode) &&
        !ctx.isInsideNestedEditorRoot(editable, domSel.anchorNode) &&
        !isForeign(domSel.anchorNode) &&
        (domSel.anchorNode !== cached.aNode ||
          domSel.anchorOffset !== cached.aOff ||
          domSel.focusNode !== cached.fNode ||
          domSel.focusOffset !== cached.fOff)
      ) {
        ctx.onSelectionChange();
      }
    }
    if (ctx.isAndroid && ctx.getPendingAndroidCtrlDelete()) {
      handleRichAndroidKeyUp(ctx, rawEvent);
    }
  };

const resolvePrimaryScrollContainerRich: DomRichFeaturesModule['resolvePrimaryScrollContainerRich'] =
  (ctx) => {
    const { adopt, doc, editable, host, options, scrollTarget } = ctx;
    if (options.scrollContainer) return options.scrollContainer;
    const win = doc.defaultView;
    if (win && typeof win.getComputedStyle === 'function') {
      let cur: HTMLElement | null = adopt ? editable : host;
      while (cur && cur !== doc.body && cur !== doc.documentElement) {
        const ov = win.getComputedStyle(cur).overflowY;
        if (
          (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
          cur.scrollHeight > cur.clientHeight
        ) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }
    return scrollTarget ?? null;
  };

const revealVirtualBlockIfOffscreenRich: DomRichFeaturesModule['revealVirtualBlockIfOffscreenRich'] =
  (ctx, blockIdx) => {
    const { editor, repairTextHosts, root, slotView } = ctx;
    if (!slotView.isVirtualized || !slotView.scrollTo) return false;
    if (blockIdx < 0 || blockIdx >= editor.read.blockCount(root)) return false;
    const metrics = slotView.getBlockOffset?.(blockIdx);
    const vp = slotView.getViewportMetrics?.();
    if (!metrics || !vp) return false;
    const mountedEl = slotView.getBlockElement(blockIdx);
    const offscreen =
      !mountedEl ||
      metrics.offset < vp.scrollTop ||
      metrics.offset + metrics.height > vp.scrollTop + vp.viewportHeight;
    if (!offscreen) return false;
    const targetTop = Math.max(
      0,
      Math.round(
        metrics.offset - Math.max(0, (vp.viewportHeight - metrics.height) / 3)
      )
    );
    slotView.scrollTo(targetTop);
    repairTextHosts?.();
    return true;
  };

const syncInjectedEditorAttrsInSubtreeRich: DomRichFeaturesModule['syncInjectedEditorAttrsInSubtreeRich'] =
  (domEl, node, path, domSpec, kit, schema, editor, insideInline, h) => {
    if (!isElementNode(node)) return;
    if (
      !kit?.injects.length &&
      !domSpec?.element &&
      !kit?.domElementSpecs.size
    ) {
      return;
    }
    const kitElFn = kit?.domElementSpecs.get(node.type);
    const rawSpec = domSpec?.element
      ? domSpec.element(node, path)
      : kitElFn
        ? kitElFn(node, path)
        : h.defaultElementSpec(node, {
            includeEditorAttrs: true,
            insideInline,
            schema,
          });
    const injectedSpec = kit?.injects.length
      ? h.applyKitInjectsToSpec(rawSpec, node, path, kit, editor)
      : rawSpec;
    h.syncExtraEditorSpecAttrs(domEl, injectedSpec);
    const childElements = node.children.filter(isElementNode);
    if (childElements.length === 0) return;
    const domKids = h.getDirectEditorElements(getContentContainer(domEl));
    if (domKids.length !== childElements.length) return;
    const childInsideInline =
      insideInline ||
      Boolean(schema?.isInline(node.type)) ||
      h.INLINE_CONTENT_TAGS.has(sanitizeTag(injectedSpec.tag, 'div'));
    let elemOrd = 0;
    for (let i = 0; i < node.children.length; i += 1) {
      const ch = node.children[i];
      if (!isElementNode(ch)) continue;
      const chDom = domKids[elemOrd];
      elemOrd += 1;
      if (chDom) {
        syncInjectedEditorAttrsInSubtreeRich(
          chDom,
          ch,
          [...path, i],
          domSpec,
          kit,
          schema,
          editor,
          childInsideInline,
          h
        );
      }
    }
  };

export const domRichFeaturesModule: DomRichFeaturesModule = {
  applyParsedHtmlSlice,
  captureBottomPaddingPointerDown,
  collectReferencedRootsRich,
  commitMultilinePlainTextPasteRich,
  createPasteTaggedEditor,
  deferTrustedPasteToBeforeInputRich,
  deleteRangeTxRich,
  deleteSelectedRangeRich,
  deleteVoidPathsRich,
  encodePluginTransferFormats,
  ensureMixedEmptyTextSpacersRich,
  enrichVoidNodesForClipboardDisplay,
  executeInsertParagraphRich,
  extendDragOntoBlockVoid,
  extractCollapsedVoidCopySliceRich,
  extractCoverageFilteredCopySlice,
  extractSingleUrlMatchingHtml,
  findDOMNodeForTargetRich,
  findDOMNodeInViewRich,
  focusDomHostRich,
  fromDOMPointRich,
  findDecoratedContentContainer,
  findEventRange,
  findInlineLinkEndExit,
  getStrippedMarksAtLeafEnd,
  getUploadSubmitFn,
  handleBeforeInputTranspose,
  handleBeforeInputWordLineDeleteRich,
  handleBidiHomeEnd,
  handleBottomPaddingPointerUp,
  handleCodeBlockPointerDown,
  handleDraggableInlineVoidPointerUp,
  handleDragOverTextRich,
  handleDropTextRich,
  handleDroppedFilesUpload,
  handleInlineVoidDrop,
  handleKeyUpEditableRich,
  handleMacOpenLine,
  handleNonTextSyncSelectionRich,
  handleObjectBlockPointerDown,
  handleOnInputFallbackRich,
  handlePointerMoveEdgeScroll,
  handlePointerUpDocRich,
  handleRichAndroidKeyUp,
  handleRichArrowKeyDown,
  handleRichCharDeleteBoundary,
  handleRichCharDeleteJoin,
  handleRichCharDeletePre,
  handleRichCompositionEnd,
  handleRichCompositionStart,
  handleRichCompositionUpdate,
  handleRichHtmlPasteAsync,
  handleRichSelectionChangePre,
  handleRichSelectionChangeClamps,
  handleRichShiftArrowKeyDown,
  handleSetRootMemberArrow,
  handleTrailingInlinePointerDown,
  handleTripleClickRich,
  handleVoidBlockDrop,
  handleVoidDragStart,
  handleWordAndParagraphArrowKeyDown,
  insertDroppedRichPayload,
  insertNonInclusiveLeafEndSplit,
  insertTextExitingInlineLink,
  isCaptionElementVisible,
  isForeignWidgetClipboardTargetRich,
  isPathInsideHiddenSkipBoundary,
  isPlainHtmlPayload,
  isSetRootOwner,
  isSuggestingModeActive,
  mergeCompositionStartHistory,
  normalizeBuiltInPasteSliceRich,
  patchMixedInlineRefreshRich,
  probeDomLineStartForBackwardDelete,
  redrawBlocksRich,
  revealMountRich,
  revealVirtualBlockIfOffscreenRich,
  relocateCompositionSelection,
  relocateDraggedTextRich,
  resetWholeRootAfterDelete,
  resolveActiveViewForSameRootRich,
  resolveBeforeInputTargetRangeRich,
  resolveCaretPointFromCoordsRich,
  resolveCodeBlockLineClickPoint,
  resolveCoverageBoundaryDomPoint,
  resolveDecoratedDOMPoint,
  resolvePrimaryScrollContainerRich,
  resolveRangeRectRich,
  resolveRangeRich,
  resolveRangeToDOMRich,
  runDeferredAndroidCtrlDelete,
  serializeCopyPlainText,
  serializeRichClipboardSliceHtml,
  splitObjectBlockOnEnter,
  syncInjectedEditorAttrsInSubtreeRich,
  trackCompositionCommit,
  toDOMPointRich,
  toDecoratedDOMPoint,
  tryDecodePluginTransferFormats,
  tryPasteSingleUrl,
  updateDropCursor,
  wrappersMatchDom,
};
