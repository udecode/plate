import {
  BLOCK_PHRASING_TAGS,
  type HtmlRenderSpec,
  isPlainTextLeaf,
  LEAF_MARK_TAGS,
} from '../../core/dom-html-shared';
import { editOnly } from '../../core/edit-only';
import * as F from '../../core/facets';
import { injectedAnchors } from '../../core/injected-anchor';
import type { CompiledPlugins } from '../../core/plugin-core';
import { isString } from '../../core/plugin-utils';
import { type Reader, readStateOf } from '../../core/read-state';
import * as RS from '../../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText } from '../../core/render-values';
import type { CompiledSchema } from '../../core/schema';
import { getTextBlockDirection } from '../../core/text-direction';
import {
  type Descendant,
  type ElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type TextNode,
} from '../../core/types';
import { sanitizeHtmlFragment, serializeHtmlAttrs } from './write';

interface BatchOpts {
  readonly domSpec?: HtmlRenderSpec;
  readonly editor?: unknown;
  readonly externalTextLabels?: Readonly<Record<string, string>>;
  readonly hasWidgetComponent?: (el: ElementNode) => boolean;
  readonly isWidgetElement?: (el: ElementNode, path: Path) => boolean;
  readonly plugins?: CompiledPlugins;
  readonly readOnly?: boolean;
  readonly renderWidgetStatic?: (
    el: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly resolveKey?: (node: Descendant) => NodeKey;
  readonly schema?: CompiledSchema;
  readonly widgetTypes?: ReadonlySet<string>;
}

const specAttrs = (
  s: Pick<F.DOMElementSpecHint, 'attrs' | 'className' | 'style'>,
  prot?: Readonly<Record<string, string | undefined>>
) => serializeHtmlAttrs(s.attrs, s.className, s.style, prot);
const keyOf = (n: Descendant, o: BatchOpts) => {
  const k =
    o.resolveKey?.(n) ??
    (o.editor && typeof o.editor === 'object' && '~state' in o.editor
      ? readStateOf(o.editor as Reader)?.getNodeKey?.(n)
      : undefined);
  return k != null ? String(k) : undefined;
};

function renderLeaf(
  leaf: TextNode,
  path: Path,
  o: BatchOpts,
  emitBr: boolean,
  emitZw: boolean,
  nodeKey?: string
): string {
  const raw = leaf.text;
  const { domSpec, plugins } = o;
  const schema =
    o.schema ??
    (o.editor && typeof o.editor === 'object' && '~state' in o.editor
      ? readStateOf(o.editor as Reader)?.schema
      : undefined);
  const leafFns = plugins?.getFacet(F.domLeafSpecFacet) ?? [];
  const kAttr =
    nodeKey === undefined
      ? ''
      : ` data-editor-node-key="${escapeHtmlAttr(nodeKey)}"`;
  const deco = domSpec?.decorateTextLeaf?.(leaf, path);
  let inner =
    deco?.length && domSpec?.renderText
      ? domSpec.renderText(raw, deco, new Set())
      : raw
        ? escapeHtmlText(raw)
        : emitZw
          ? '<span data-editor-zero-width="z" data-editor-length="0">\uFEFF</span>'
          : emitBr
            ? '<span data-editor-zero-width="n" data-editor-length="0"><br></span>'
            : '';
  const hasCustom = Boolean(domSpec?.leaf || leafFns.length);
  if (
    isPlainTextLeaf(leaf) &&
    !hasCustom &&
    !plugins?.getFacet(F.injectFacet).length
  ) {
    return emitZw || emitBr
      ? `<span data-editor-node="text"${kAttr}>${inner}</span>`
      : raw
        ? `<span data-editor-node="text"${kAttr} data-editor-string="true">${inner}</span>`
        : inner;
  }
  let style: Record<string, string | number | undefined> | undefined;
  for (const k of ['color', 'backgroundColor']) {
    if (isString(leaf[k])) (style ??= {})[k] = leaf[k];
  }
  let customAttrs: Record<string, string | undefined> | undefined;
  let customClass = '';
  const [tags, seen]: [Array<{ attrs: string; tag: string }>, Set<string>] = [
    [],
    new Set(),
  ];
  for (const fn of domSpec?.leaf ? [domSpec.leaf, ...leafFns] : leafFns) {
    const sp = fn(leaf, leaf, path, o.readOnly);
    for (const t of sp.tags ?? []) {
      const safe = RS.sanitizeTag(isString(t) ? t : t.tag, 'span');
      if (!RS.VOID_TAGS.has(safe) && !seen.has(safe)) {
        seen.add(safe);
        tags.push({ attrs: isString(t) ? '' : specAttrs(t), tag: safe });
      }
    }
    if (sp.attrs) customAttrs = Object.assign(customAttrs ?? {}, sp.attrs);
    customClass = RS.joinCls(customClass, sp.className);
    if (sp.style) style = Object.assign(style ?? {}, sp.style);
  }
  if (plugins?.getFacet(F.injectFacet).length && schema) {
    const inj = RS.injectProps(
      { attrs: customAttrs, className: customClass, style },
      leaf,
      path,
      plugins,
      schema,
      o.editor,
      o.readOnly
    );
    customAttrs = inj.attrs ?? customAttrs;
    customClass = inj.className ?? '';
    style = inj.style ?? style;
  }
  for (let i = LEAF_MARK_TAGS.length - 1; i >= 0; i -= 1) {
    const [k, tag] = LEAF_MARK_TAGS[i];
    if (leaf[k] != null && leaf[k] !== false && !seen.has(tag)) {
      tags.unshift({
        attrs: tag === 'code' ? ' class="editor-code"' : '',
        tag,
      });
    }
  }
  if (raw) inner = `<span data-editor-string="true">${inner}</span>`;
  for (const { attrs, tag } of tags) {
    inner = `<${tag}${attrs}>${inner}</${tag}>`;
  }
  if (style || customAttrs || customClass || hasCustom) {
    inner = `<span${serializeHtmlAttrs(customAttrs, customClass || undefined, style, { 'data-editor-leaf': 'true' })}>${inner}</span>`;
  }
  return `<span data-editor-node="text"${kAttr}${hasCustom ? ' data-editor-dom-sync="true"' : ''}>${inner}</span>`;
}

function renderNode(
  node: Descendant,
  path: Path,
  o: BatchOpts,
  inInline = false,
  isSole = false,
  hasSibs = false
): string {
  if (isTextNode(node)) {
    const emitZw = (hasSibs || inInline) && !node.text;
    const emitBr = isSole && !inInline && !emitZw;
    return renderLeaf(
      node,
      path,
      o,
      emitBr,
      emitZw,
      emitZw || emitBr || node.text ? keyOf(node, o) : undefined
    );
  }
  const { domSpec, plugins, schema } = o;
  const kitFn =
    o.readOnly &&
    editOnly(plugins?.getFacet(F.editOnlyFacet), node.type, 'render')
      ? undefined
      : plugins?.getFacet(F.domElementSpecFacet).get(node.type);
  const base =
    (domSpec?.element ?? kitFn)?.(node, path) ??
    RS.defaultElementSpec(node, {
      includeEditorAttrs: true,
      insideInline: inInline,
      schema,
    });
  const spec =
    plugins?.getFacet(F.injectFacet).length && schema
      ? RS.applyInjectsToSpec(
          base,
          node,
          path,
          plugins,
          schema,
          o.editor,
          o.readOnly
        )
      : base;
  const fb = inInline || schema?.isInline(node.type) ? 'span' : 'div';
  const tag = RS.sanitizeTag(spec.tag, fb);
  const inline =
    RS.INLINE_CONTENT_TAGS.has(tag) || schema?.isInline(node.type) === true;
  const childInline = inInline || BLOCK_PHRASING_TAGS.has(tag) || inline;
  const isWidget =
    spec.widget === true ||
    (o.widgetTypes?.has(node.type) ?? o.isWidgetElement?.(node, path) === true);
  const isVoid = spec.void === true || schema?.isVoid(node.type) === true;
  const keyStr = keyOf(node, o);
  const kids = node.children
    .map((c, i) =>
      renderNode(
        c,
        [...path, i],
        o,
        childInline,
        node.children.length === 1,
        node.children.length > 1
      )
    )
    .join('');
  const hasOwn =
    isWidget && (!o.hasWidgetComponent || o.hasWidgetComponent(node));
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(spec.attrs ?? {})) {
    if (
      v !== undefined &&
      (k.toLowerCase().startsWith('data-editor-authored-') ||
        RS.isExtraEditorAttr(k.toLowerCase()))
    ) {
      extra[k] = v;
    }
  }
  const prot: Record<string, string | undefined> = {
    [hasOwn ? 'data-editor-widget' : 'data-editor-node']: 'element',
    'data-align':
      isString(node.align) && RS.VALID_ALIGNS.has(node.align)
        ? node.align
        : undefined,
    'data-editor-node-key': keyStr,
    'data-foreign-surface': spec.foreignSurface || undefined,
    'data-node-type': node.type,
    'data-widget-key': isWidget ? keyStr : undefined,
    dir:
      !inline && !isVoid && !hasOwn && !spec.attrs?.dir
        ? getTextBlockDirection(node, schema)
        : undefined,
    id: spec.attrs && injectedAnchors.get(spec.attrs),
    ...extra,
    ...(spec.attrs?.contentEditable === 'false' && {
      contenteditable: 'false',
    }),
    ...(spec.attrs?.spellCheck === 'false' && { spellcheck: 'false' }),
    ...(isVoid && { contenteditable: 'false', 'data-editor-void': 'true' }),
  };
  if (isWidget) {
    const host =
      !/^(?:tr|td|th|tbody|thead|tfoot)$/.test(tag) &&
      (hasOwn || RS.VOID_TAGS.has(tag))
        ? fb
        : tag;
    const attrs = hasOwn
      ? serializeHtmlAttrs(undefined, undefined, undefined, prot)
      : specAttrs(spec, prot);
    if (/^(?:tr|tbody|thead|tfoot)$/.test(host)) {
      return `<${host}${attrs}>${kids}</${host}>`;
    }
    const [slot, st] =
      childInline || /^(?:p|a|span|code|pre|h[1-6])$/.test(host)
        ? ['span', '']
        : ['div', ' style="display:contents"'];
    const label = o.externalTextLabels?.[node.type];
    const stHtml =
      typeof label === 'string'
        ? `<span aria-label="${escapeHtmlAttr(label)}" contenteditable="false" data-editor-external-text="" data-editor-external-text-path="${path.join(',')}" data-foreign-surface="external-text" role="group" style="display:block"></span>`
        : o.renderWidgetStatic
          ? sanitizeHtmlFragment(
              o.renderWidgetStatic(node, isVoid ? '' : kids) ?? ''
            )
          : '';
    const content =
      !isVoid && node.children.length
        ? `<${slot} data-widget-content="true"${o.readOnly ? ' contenteditable="false"' : ''}${typeof label !== 'string' && stHtml ? ' data-widget-static-hidden="true" hidden="" style="display:none"' : st}>${kids}</${slot}>`
        : '';
    return `<${host}${attrs}><${slot} data-widget-portal="true"${stHtml ? ' data-widget-static="true"' : ''}${isVoid ? ' contenteditable="false"' : ''}${st}>${stHtml}</${slot}>${content}</${host}>`;
  }
  const wrappers =
    !RS.VOID_TAGS.has(tag) && Array.isArray(spec.wrappers)
      ? spec.wrappers.filter(
          (w) => !RS.VOID_TAGS.has(RS.sanitizeTag(w.tag, 'div'))
        )
      : [];
  const attrs = specAttrs(
    spec,
    wrappers.length ? { ...prot, 'data-dom-wrappers': 'true' } : prot
  );
  if (RS.VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
  let inner = kids;
  for (let i = wrappers.length - 1; i >= 0; i -= 1) {
    const wTag = RS.sanitizeTag(wrappers[i].tag, 'div');
    inner = `<${wTag}${specAttrs(wrappers[i], i === wrappers.length - 1 ? { 'data-dom-content': 'true' } : undefined)}>${inner}</${wTag}>`;
  }
  return `<${tag}${attrs}>${inner}</${tag}>`;
}

/** Renders a contiguous batch of top-level nodes into a single HTML string (used by SSR hydration). */
export function renderNodesBatchHtml(
  nodes: readonly Descendant[],
  startIdx: number,
  domSpec?: HtmlRenderSpec,
  wh?: {
    readonly externalTextLabels?: Readonly<Record<string, string>>;
    readonly hasWidgetComponent?: (element: ElementNode) => boolean;
    readonly isWidgetElement?: (element: ElementNode, path: Path) => boolean;
    readonly renderWidgetStatic?: (
      element: ElementNode,
      childrenHtml: string
    ) => string | undefined;
    readonly widgetTypes?: () => ReadonlySet<string> | undefined;
  },
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema,
  plugins?: CompiledPlugins,
  readOnly?: boolean,
  editor?: unknown
): string {
  const widgetTypes = wh?.widgetTypes?.();
  const o: BatchOpts = {
    domSpec,
    editor,
    externalTextLabels: wh?.externalTextLabels,
    hasWidgetComponent: wh?.hasWidgetComponent,
    isWidgetElement:
      widgetTypes !== undefined ? undefined : wh?.isWidgetElement,
    plugins,
    readOnly,
    renderWidgetStatic: wh?.renderWidgetStatic,
    resolveKey,
    schema,
    widgetTypes,
  };
  return nodes.map((n, i) => renderNode(n, [startIdx + i], o)).join('');
}
