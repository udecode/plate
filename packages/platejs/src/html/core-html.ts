import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import {
  domElementSpecFacet,
  domLeafSpecFacet,
  editOnlyFacet,
  injectFacet,
  renderStaticFacet,
  slotFacet,
} from '../core/facets';
import { injectedAnchors } from '../core/injected-anchor';
import { isString } from '../core/plugin-utils';
import {
  applyInjectsToSpec,
  defaultElementSpec,
  INLINE_CONTENT_TAGS,
  isExtraEditorAttr,
  sanitizeTag,
  VALID_ALIGNS,
  VOID_TAGS,
} from '../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import { getTextBlockDirection } from '../core/text-direction';
import type { Descendant, Path, TextNode } from '../core/types';
import { isTextNode } from '../core/types';
import {
  assignAuthoredAttrs,
  BLOCK_PHRASING_TAGS,
  INERT_ATTR_OPTS,
  nodeKeyAttribute,
  paragraphClass,
  resolveRenderNodeKey,
  sanitizeCustom,
  serializeAttrs,
  serializeSpecAttrs,
  SIMPLE_BLOCK_TAGS,
  SIMPLE_FAST_SPEC_TAGS,
  type UnifiedRenderOptions,
} from './core-html.attrs.internal';
import {
  renderLeafToHtml,
  renderWidgetToHtml,
} from './core-html.leaf.internal';
import {
  decodeHtmlEntities,
  isPlainTextLeaf,
  LEAF_MARK_TAGS,
} from './html-scan';

export {
  isUnsafeStyleAttr,
  SAFE_HTML_TAGS,
  sanitizeUrl,
  VOID_TAGS,
} from '../core/render-spec';
export {
  type HtmlRenderSpec,
  type LeafDecorationSpan,
  renderDecoratedRawText,
  resolveInlineReplaceWinners,
  resolveSanitizedAttrs,
  serializeAttrs,
  type UnifiedRenderOptions,
} from './core-html.attrs.internal';
export { decodeHtmlEntities, escapeHtmlText };

/** Renders an editor element or text descendant to an HTML string. */
export function renderNodeToHtml(
  node: Descendant,
  path: Path,
  options: UnifiedRenderOptions = {},
  insideInline = false,
  isSoleChild = false,
  forceLeafSpan = false,
  hasInlineSiblings = false,
  insideInlineElement = insideInline
): string {
  const includeEditorAttrs = options.includeEditorAttrs === true;
  if (isTextNode(node)) {
    const emitEmptyZeroWidth =
      includeEditorAttrs &&
      (hasInlineSiblings || insideInlineElement) &&
      !node.text;
    const emitEmptyBr =
      includeEditorAttrs && isSoleChild && !insideInlineElement;
    return renderLeafToHtml(node, path, {
      domSpec: options.domSpec,
      editor: options.editor,
      emitEmptyBr,
      emitEmptyZeroWidth,
      forceLeafSpan,
      includeEditorAttrs,
      inertRemoteMedia: options.inertRemoteMedia,
      nodeKey:
        emitEmptyZeroWidth ||
        (emitEmptyBr && !node.text) ||
        (options.wrapStringSpan === true && !!node.text)
          ? resolveRenderNodeKey(node, options)
          : undefined,
      plugins: options.plugins,
      readOnly: options.readOnly,
      schema: options.schema,
      wrapStringSpan: !!options.wrapStringSpan,
    });
  }

  const el = node;
  if (!includeEditorAttrs) {
    const ext = options.externalTextFallback?.(el);
    if (ext !== undefined) {
      return `<pre data-external-text="true">${escapeHtmlText(ext)}</pre>`;
    }
  }

  const { domSpec, plugins } = options;
  const schema =
    options.schema ??
    (options.editor &&
    typeof options.editor === 'object' &&
    'state' in options.editor
      ? (options.editor as Editor).state.schema
      : undefined);
  const domElementSpecs = plugins?.getFacet(domElementSpecFacet);
  const domLeafSpecs = plugins?.getFacet(domLeafSpecFacet);
  const overrideElementFn = domSpec?.element;
  const kitElementFn =
    options.readOnly &&
    editOnly(plugins?.getFacet(editOnlyFacet), el.type, 'render')
      ? undefined
      : domElementSpecs?.get(el.type);
  const customElementFn = overrideElementFn ?? kitElementFn;
  const isWidgetByType = options.widgetTypes?.has(el.type);
  const hasKitInjects = Boolean(plugins?.getFacet(injectFacet).length);
  const hasLeafHooks =
    hasKitInjects ||
    domSpec?.leaf ||
    domSpec?.decorateTextLeaf ||
    domLeafSpecs?.length;
  const needsChildPaths = Boolean(
    overrideElementFn ||
    hasLeafHooks ||
    (isWidgetByType === undefined && options.isWidgetElement) ||
    domElementSpecs?.size
  );

  const evaluatedKitSpec =
    !overrideElementFn && kitElementFn ? kitElementFn(el, path) : undefined;
  const fastTag =
    SIMPLE_BLOCK_TAGS[el.type] ??
    (evaluatedKitSpec && SIMPLE_FAST_SPEC_TAGS.has(evaluatedKitSpec.tag)
      ? evaluatedKitSpec.tag
      : undefined);
  const paragraph = el.type === 'paragraph' || el.type === 'p';
  let isTrivialKitSpec = !overrideElementFn;
  let kitClass = '';
  if (evaluatedKitSpec) {
    isTrivialKitSpec = evaluatedKitSpec.tag === fastTag;
    if (isTrivialKitSpec) {
      for (const [k, v] of Object.entries(evaluatedKitSpec)) {
        if (!v || k === 'tag') continue;
        if (k === 'className' && isString(v)) kitClass = v;
        else {
          isTrivialKitSpec = false;
          break;
        }
      }
    }
  }

  const nodeKeyStr = includeEditorAttrs
    ? resolveRenderNodeKey(el, options)
    : undefined;

  if (
    includeEditorAttrs &&
    !insideInline &&
    !schema?.isInline(el.type) &&
    fastTag &&
    isTrivialKitSpec &&
    !hasLeafHooks &&
    !plugins?.getFacet(slotFacet).get('wrapNodeChildren')?.length &&
    el.align === undefined &&
    el.indent === undefined &&
    !el.authored &&
    (isWidgetByType === undefined
      ? !options.isWidgetElement
      : !isWidgetByType) &&
    !schema?.isVoid(el.type) &&
    el.children.length > 0
  ) {
    const kids = el.children;
    const first = kids[0];
    const empty =
      kids.length === 1 &&
      isTextNode(first) &&
      !first.text &&
      isPlainTextLeaf(first);
    if (
      empty ||
      kids.every(
        (kid) => isTextNode(kid) && kid.text && isPlainTextLeaf(kid, true)
      )
    ) {
      let inner = '';
      if (empty) {
        inner = renderLeafToHtml(first, path, {
          emitEmptyBr: true,
          includeEditorAttrs,
          nodeKey: resolveRenderNodeKey(first, options),
        });
      } else {
        let prevWasPlain = false;
        for (const leaf of kids as readonly TextNode[]) {
          const rawSeg = escapeHtmlText(leaf.text);
          let seg = rawSeg;
          for (const [key, tag] of LEAF_MARK_TAGS) {
            if (leaf[key] != null && leaf[key] !== false) {
              seg = `<${tag}>${seg}</${tag}>`;
            }
          }
          if (seg === rawSeg && prevWasPlain) {
            seg = `<span data-editor-leaf="true">${seg}</span>`;
          }
          prevWasPlain = seg === rawSeg;
          inner += seg;
        }
      }
      const fastClass = paragraph
        ? paragraphClass(kitClass)
        : evaluatedKitSpec
          ? kitClass
          : /^(?:heading|h[1-6])$/.test(el.type)
            ? 'editor-heading'
            : '';
      const fastDir = getTextBlockDirection(el, schema);
      return `<${fastTag}${fastClass ? ` class="${escapeHtmlAttr(fastClass)}"` : ''}${fastDir ? ` dir="${fastDir}"` : ''} data-editor-node="element"${nodeKeyAttribute(nodeKeyStr)} data-node-type="${escapeHtmlAttr(el.type)}">${inner}</${fastTag}>`;
    }
  }

  const baseSpec =
    evaluatedKitSpec ??
    customElementFn?.(el, path) ??
    defaultElementSpec(el, { includeEditorAttrs, insideInline, schema });
  const injectedSpec =
    hasKitInjects && plugins && schema
      ? applyInjectsToSpec(
          baseSpec,
          el,
          path,
          plugins,
          schema,
          options.editor,
          options.readOnly
        )
      : baseSpec;
  const spec =
    includeEditorAttrs && paragraph
      ? { ...injectedSpec, className: paragraphClass(injectedSpec.className) }
      : injectedSpec;

  const fallbackTag =
    insideInline || schema?.isInline(el.type) ? 'span' : 'div';
  const tag = sanitizeTag(spec.tag, fallbackTag);
  const inline =
    INLINE_CONTENT_TAGS.has(tag) || schema?.isInline(el.type) === true;
  const childInsideInline =
    insideInline || BLOCK_PHRASING_TAGS.has(tag) || inline;
  const childInsideInlineElement = insideInlineElement || inline;
  const isWidget =
    includeEditorAttrs &&
    (spec.widget === true ||
      (isWidgetByType ?? options.isWidgetElement?.(el, path) === true));
  const isVoid = spec.void === true || schema?.isVoid(el.type) === true;

  let childrenHtml = '';
  if (
    isWidget &&
    !isVoid &&
    !hasLeafHooks &&
    el.children.length === 1 &&
    isTextNode(el.children[0]) &&
    el.children[0].text &&
    isPlainTextLeaf(el.children[0])
  ) {
    childrenHtml = escapeHtmlText(el.children[0].text);
  } else {
    const kids = el.children;
    for (let i = 0; i < kids.length; i += 1) {
      childrenHtml += renderNodeToHtml(
        kids[i],
        needsChildPaths ? [...path, i] : path,
        options,
        childInsideInline,
        kids.length === 1,
        i > 0 && isTextNode(kids[i - 1]),
        kids.length > 1,
        childInsideInlineElement
      );
    }
  }

  if (!includeEditorAttrs) {
    const customStatic = plugins?.getFacet(renderStaticFacet).get(el.type);
    if (customStatic) {
      const rendered = customStatic.render(
        el,
        childrenHtml,
        customStatic.options
      );
      if (isString(rendered)) return sanitizeCustom(rendered, options);
    }
  }

  const attrOpts = options.inertRemoteMedia ? INERT_ATTR_OPTS : undefined;
  const injectedAuthored: Record<string, string> = {};
  const injectedExtra: Record<string, string> = {};
  for (const [k, v] of Object.entries(spec.attrs ?? {})) {
    if (v === undefined) continue;
    const lower = k.toLowerCase();
    if (lower.startsWith('data-editor-authored-')) {
      injectedAuthored[k] = v;
    } else if (includeEditorAttrs && isExtraEditorAttr(lower)) {
      injectedExtra[k] = v;
    }
  }
  if (
    includeEditorAttrs &&
    el.authored &&
    !Object.keys(injectedAuthored).length
  ) {
    assignAuthoredAttrs(injectedAuthored, el.authored);
  }
  const hasOwnWidgetComp =
    isWidget && (!options.hasWidgetComponent || options.hasWidgetComponent(el));
  const protectedAttrs: Record<string, string | undefined> = includeEditorAttrs
    ? {
        [hasOwnWidgetComp ? 'data-editor-widget' : 'data-editor-node']:
          'element',
        'data-align':
          isString(el.align) && VALID_ALIGNS.has(el.align)
            ? el.align
            : undefined,
        'data-editor-node-key': nodeKeyStr,
        'data-foreign-surface': spec.foreignSurface || undefined,
        'data-node-type': el.type,
        'data-widget-key': isWidget ? nodeKeyStr : undefined,
        dir:
          !inline && !isVoid && !hasOwnWidgetComp && !spec.attrs?.dir
            ? getTextBlockDirection(el, schema)
            : undefined,
        id: spec.attrs && injectedAnchors.get(spec.attrs),
        ...injectedAuthored,
        ...injectedExtra,
        ...(isVoid
          ? {
              ...(!isWidget &&
              !inline &&
              !VOID_TAGS.has(tag) &&
              spec.wrappers?.some(
                (w) => w.attrs?.['data-editor-spacer'] === 'true'
              )
                ? {}
                : { contenteditable: 'false' }),
              'data-editor-void': 'true',
            }
          : {}),
      }
    : injectedAuthored;

  if (spec.attrs?.contentEditable === 'false') {
    protectedAttrs.contenteditable = 'false';
  }

  if (isWidget) {
    return renderWidgetToHtml({
      attrOpts,
      childInsideInline,
      childrenHtml,
      el,
      fallbackTag,
      hasOwnWidgetComp,
      isVoid,
      options,
      path,
      protectedAttrs,
      spec,
      tag,
    });
  }

  const isVoidTag = VOID_TAGS.has(tag);
  if (
    tag === 'img' &&
    !isVoid &&
    el.children.some((c) => !isTextNode(c) || c.text !== '')
  ) {
    return `<figure${serializeAttrs(undefined, undefined, undefined, protectedAttrs, attrOpts)}><img${serializeSpecAttrs(spec, {}, attrOpts)}><figcaption>${childrenHtml}</figcaption></figure>`;
  }
  const validWrappers =
    !isVoidTag && Array.isArray(spec.wrappers)
      ? spec.wrappers.filter((w) => !VOID_TAGS.has(sanitizeTag(w.tag, 'div')))
      : [];
  const attrs = serializeSpecAttrs(
    spec,
    validWrappers.length && includeEditorAttrs
      ? { ...protectedAttrs, 'data-dom-wrappers': 'true' }
      : protectedAttrs,
    attrOpts
  );
  if (isVoidTag) return `<${tag}${attrs}>`;

  let inner = childrenHtml;
  for (let i = validWrappers.length - 1; i >= 0; i -= 1) {
    const w = validWrappers[i];
    const wTag = sanitizeTag(w.tag, 'div');
    const wAttrs = serializeSpecAttrs(
      w,
      i === validWrappers.length - 1 && includeEditorAttrs
        ? { 'data-dom-content': 'true' }
        : undefined,
      attrOpts
    );
    inner = `<${wTag}${wAttrs}>${inner}</${wTag}>`;
  }
  return `<${tag}${attrs}>${inner}</${tag}>`;
}
