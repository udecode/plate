import type { Editor } from '../core/editor-types';
import {
  type DOMElementSpecHint,
  type DOMLeafSpecHint,
  domLeafSpecFacet,
  injectFacet,
} from '../core/facets';
import type { CompiledPlugins } from '../core/plugin-core';
import { isString } from '../core/plugin-utils';
import {
  injectProps,
  joinCls,
  sanitizeTag,
  VOID_TAGS,
} from '../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import type { CompiledSchema } from '../core/schema';
import type { ElementNode, Path, TextNode } from '../core/types';
import {
  assignAuthoredAttrs,
  hasDefinedProp,
  type HtmlRenderSpec,
  INERT_ATTR_OPTS,
  isCommentDecorAttr,
  nodeKeyAttribute,
  renderDecoratedRawText,
  sanitizeCustom,
  serializeAttrs,
  serializeSpecAttrs,
  type UnifiedRenderOptions,
} from './core-html.attrs.internal';
import { isPlainTextLeaf, LEAF_MARK_TAGS } from './html-scan';

/** Renders a single text leaf node with marks and decorations to an HTML string. */
export function renderLeafToHtml(
  leaf: TextNode,
  path: Path,
  options: {
    readonly domSpec?: HtmlRenderSpec;
    readonly editor?: unknown;
    readonly emitEmptyBr?: boolean;
    readonly emitEmptyZeroWidth?: boolean;
    readonly forceLeafSpan?: boolean;
    readonly includeEditorAttrs?: boolean;
    readonly inertRemoteMedia?: boolean;
    readonly nodeKey?: string;
    readonly plugins?: CompiledPlugins;
    readonly readOnly?: boolean;
    readonly schema?: CompiledSchema;
    readonly wrapStringSpan?: boolean;
  } = {}
): string {
  const rawText = leaf.text;
  const { domSpec, includeEditorAttrs, plugins, wrapStringSpan } = options;
  const schema =
    options.schema ??
    (options.editor &&
    typeof options.editor === 'object' &&
    'state' in options.editor
      ? (options.editor as Editor).state.schema
      : undefined);
  const leafSpecFns = plugins?.getFacet(domLeafSpecFacet) ?? [];
  const hasInjects = Boolean(plugins?.getFacet(injectFacet).length);
  const emptyEditor = !rawText && includeEditorAttrs === true;
  const emitEmptyZw = emptyEditor && options.emitEmptyZeroWidth === true;
  const emitEmptyBlockBr =
    emptyEditor && !emitEmptyZw && options.emitEmptyBr === true;
  let nodeKeyAttr = nodeKeyAttribute(options.nodeKey);
  const decoratedSpans = domSpec?.decorateTextLeaf?.(leaf, path);
  const hasDecoratedSpans = !!decoratedSpans?.length;
  const decoratedCommentIds = new Set<string>();
  const hasCustomLeafFn = !!(domSpec?.leaf || leafSpecFns.length);
  const wrapDomStringSpan =
    (hasCustomLeafFn || wrapStringSpan === true) &&
    !!rawText &&
    !hasDecoratedSpans;
  let inner = hasDecoratedSpans
    ? (domSpec?.renderText ?? renderDecoratedRawText)(
        rawText,
        decoratedSpans,
        decoratedCommentIds
      )
    : !rawText
      ? emitEmptyZw
        ? '<span data-editor-zero-width="z" data-editor-length="0">\uFEFF</span>'
        : emitEmptyBlockBr
          ? '<span data-editor-zero-width="n" data-editor-length="0"><br></span>'
          : options.emitEmptyBr
            ? '<br data-editor-br="true">'
            : ''
      : escapeHtmlText(rawText);

  const hasOtherKey = !isPlainTextLeaf(leaf);
  const plain = !hasOtherKey && !hasCustomLeafFn;
  if (plain && !hasInjects) {
    if (
      emitEmptyZw ||
      emitEmptyBlockBr ||
      (includeEditorAttrs && hasDecoratedSpans)
    ) {
      return `<span data-editor-node="text"${nodeKeyAttr}>${inner}</span>`;
    }
    if (wrapStringSpan === true && rawText) {
      return `<span data-editor-node="text"${nodeKeyAttr} data-editor-string="true">${inner}</span>`;
    }
    return options.forceLeafSpan && includeEditorAttrs && rawText
      ? `<span data-editor-leaf="true">${inner}</span>`
      : inner;
  }

  let semanticAttrs: Record<string, string> | undefined;
  if (hasOtherKey) {
    const idGroups: Record<'comment' | 'suggestion', string[]> = {
      comment: [],
      suggestion: [],
    };
    for (const key in leaf) {
      if (key === 'text' || !Object.hasOwn(leaf, key)) continue;
      const val = leaf[key];
      if (!val) continue;
      for (const kind of ['comment', 'suggestion'] as const) {
        if (key === kind && val === true) {
          if (kind !== 'comment' || !decoratedCommentIds.size) {
            (semanticAttrs ??= {})[`data-${kind}`] = 'true';
          }
        } else if (
          key.startsWith(`${kind}_`) &&
          (kind === 'suggestion' || val === true)
        ) {
          const id = key.slice(kind.length + 1).trim();
          if (
            id &&
            !/\s/.test(id) &&
            (kind !== 'comment' || !decoratedCommentIds.has(id))
          ) {
            idGroups[kind].push(id);
          }
        }
      }
      if (key === 'authored' && val) {
        const nextSem = semanticAttrs ?? {};
        if (assignAuthoredAttrs(nextSem, val, true)) semanticAttrs = nextSem;
      }
    }
    for (const kind of ['comment', 'suggestion'] as const) {
      const ids = idGroups[kind];
      if (!ids.length) continue;
      semanticAttrs ??= {};
      semanticAttrs[`data-${kind}`] = 'true';
      semanticAttrs[`data-${kind}-id`] = ids[0];
      if (ids.length > 1) semanticAttrs[`data-${kind}-ids`] = ids.join(' ');
    }
  }

  const attrOpts = options.inertRemoteMedia ? INERT_ATTR_OPTS : undefined;
  let style: Record<string, string | number | undefined> | undefined;
  for (const key of ['color', 'backgroundColor']) {
    if (isString(leaf[key])) (style ??= {})[key] = leaf[key];
  }

  let customAttrs: Record<string, string | undefined> | undefined;
  let customClass = '';
  const emittedCustomTags = new Map<string, number>();
  const customTagSpecs: Array<{ attrs: string; readonly tag: string }> = [];
  let textHost: DOMLeafSpecHint | undefined;
  let customPlacement: 'custom-leaf' | 'custom-text' | undefined;
  const override = domSpec?.leaf;
  const specs = override
    ? [override, ...leafSpecFns.filter((f) => f !== override)]
    : leafSpecFns;

  for (const fn of specs) {
    const spec = fn(leaf, leaf, path, options.readOnly) as DOMLeafSpecHint & {
      placement?: typeof customPlacement;
      textHost?: DOMLeafSpecHint;
      textKey?: string;
    };
    textHost ??= spec.textHost;
    if (spec.placement === 'custom-text' || spec.placement === 'custom-leaf') {
      customPlacement ??= spec.placement;
    }
    if (!nodeKeyAttr && spec.textKey) {
      nodeKeyAttr = nodeKeyAttribute(String(spec.textKey));
    }
    if (spec.tags) {
      const firstIndex = customTagSpecs.length;
      for (const t of spec.tags) {
        const safe = sanitizeTag(isString(t) ? t : t.tag, 'span');
        if (VOID_TAGS.has(safe)) continue;
        const attrs = isString(t)
          ? ''
          : serializeSpecAttrs(t, undefined, attrOpts);
        const prev = emittedCustomTags.get(safe);
        if (prev === undefined) {
          emittedCustomTags.set(safe, customTagSpecs.length);
        } else if (prev < firstIndex) {
          if (attrs && !customTagSpecs[prev].attrs) {
            customTagSpecs[prev] = { attrs, tag: safe };
          }
          continue;
        }
        customTagSpecs.push({ attrs, tag: safe });
      }
    }
    for (const [k, v] of Object.entries(spec.attrs ?? {})) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (decoratedCommentIds.size && isCommentDecorAttr(lower)) continue;
      if (lower.startsWith('data-editor-authored-')) {
        semanticAttrs ??= {};
        semanticAttrs[k] = v;
        semanticAttrs['data-editor-node'] ||= 'text';
      } else {
        (customAttrs ??= {})[k] = v;
      }
    }
    customClass = joinCls(customClass, spec.className);
    if (spec.style) style = Object.assign(style ?? {}, spec.style);
  }

  if (hasInjects && plugins && schema) {
    let injectedLeafAuthored: Record<string, string> | undefined;
    const injected = injectProps(
      { attrs: customAttrs, className: customClass, style },
      leaf,
      path,
      plugins,
      schema,
      options.editor,
      options.readOnly,
      (k, v) => {
        if (typeof v === 'function') {
          customPlacement ??= 'custom-leaf';
          return true;
        }
        const lower = k.toLowerCase();
        if (lower.startsWith('data-editor-authored-')) {
          (injectedLeafAuthored ??= {})[k] = String(v);
        } else if (/^data-(?:comment|authored|suggestion)(?:-|$)/.test(lower)) {
          let value = String(v);
          if (decoratedCommentIds.size && /^data-comment(?:-|$)/.test(lower)) {
            if (lower !== 'data-comment-id' && lower !== 'data-comment-ids') {
              return true;
            }
            value = value
              .split(/\s+/)
              .filter((id) => id && !decoratedCommentIds.has(id))
              .join(' ');
            if (!value) return true;
          }
          (semanticAttrs ??= {})[k] = value;
        } else {
          return false;
        }
        return true;
      }
    );
    customAttrs = injected.attrs ?? customAttrs;
    customClass = injected.className ?? '';
    style = injected.style ?? style;
    if (injectedLeafAuthored) {
      semanticAttrs ??= {};
      for (const ak of 'change kind groups author color'.split(' ')) {
        delete semanticAttrs[`data-editor-authored-${ak}`];
      }
      Object.assign(semanticAttrs, injectedLeafAuthored);
      semanticAttrs['data-editor-node'] ||= 'text';
    }
  }

  if (hasOtherKey) {
    for (let i = LEAF_MARK_TAGS.length - 1; i >= 0; i -= 1) {
      const [key, tag] = LEAF_MARK_TAGS[i];
      if (
        leaf[key] != null &&
        leaf[key] !== false &&
        !emittedCustomTags.has(tag)
      ) {
        customTagSpecs.unshift({
          attrs:
            tag === 'code' && includeEditorAttrs ? ' class="editor-code"' : '',
          tag,
        });
      }
    }
  }
  const managedHost =
    includeEditorAttrs &&
    (textHost || customPlacement || (hasCustomLeafFn && wrapStringSpan));
  const needsHost =
    emitEmptyZw ||
    emitEmptyBlockBr ||
    (includeEditorAttrs && wrapDomStringSpan);
  let hostAuthored: Record<string, string> | undefined;
  if ((managedHost || needsHost) && semanticAttrs) {
    delete semanticAttrs['data-editor-node'];
    if (!customPlacement && semanticAttrs['data-editor-authored-change']) {
      hostAuthored = {};
      for (const key of Object.keys(semanticAttrs)) {
        if (!key.startsWith('data-editor-authored-')) continue;
        hostAuthored[key] = semanticAttrs[key];
        delete semanticAttrs[key];
      }
    }
  }
  const hasTextHostProps = Boolean(
    textHost &&
    (textHost.className ||
      hasDefinedProp(textHost.attrs) ||
      hasDefinedProp(textHost.style))
  );
  if (
    includeEditorAttrs &&
    (wrapDomStringSpan || (hasDecoratedSpans && managedHost)) &&
    !customPlacement &&
    !hasTextHostProps &&
    !hostAuthored &&
    !semanticAttrs &&
    !hasDefinedProp(style) &&
    !hasDefinedProp(customAttrs) &&
    !customClass &&
    !customTagSpecs.length
  ) {
    return `<span data-editor-node="text"${nodeKeyAttr}${managedHost ? ' data-editor-dom-sync="true"' : ''}${hasCustomLeafFn ? ' data-editor-leaf="true"' : ''}${wrapDomStringSpan ? ' data-editor-string="true"' : ''}>${inner}</span>`;
  }
  if (wrapDomStringSpan) {
    const first = customTagSpecs[0];
    if (first && /^(?:code|sub|sup|mark|kbd)$/.test(first.tag)) {
      if (!first.attrs.includes('data-editor-string=')) {
        first.attrs += ' data-editor-string="true"';
      }
    } else {
      inner = `<span data-editor-string="true">${inner}</span>`;
    }
  }
  const leafSpan =
    semanticAttrs ||
    style !== undefined ||
    customAttrs ||
    customClass ||
    (hasCustomLeafFn && wrapDomStringSpan) ||
    (includeEditorAttrs && hasDecoratedSpans);
  const markHost =
    needsHost && !managedHost && !leafSpan && customTagSpecs.at(-1);
  if (markHost) markHost.attrs += ` data-editor-node="text"${nodeKeyAttr}`;
  for (const { attrs, tag } of customTagSpecs) {
    inner = `<${tag}${attrs}>${inner}</${tag}>`;
  }
  if (leafSpan) {
    inner = `<span${serializeAttrs(
      customAttrs,
      customClass || undefined,
      style,
      {
        ...(includeEditorAttrs ? { 'data-editor-leaf': 'true' } : {}),
        ...(includeEditorAttrs && hasDecoratedSpans && !managedHost
          ? { 'data-editor-node': 'text' }
          : {}),
        ...semanticAttrs,
      },
      attrOpts
    )}>${inner}</span>`;
  } else if (plain && options.forceLeafSpan && includeEditorAttrs && rawText) {
    return `<span data-editor-leaf="true">${inner}</span>`;
  }
  const hostAttrs =
    textHost || hostAuthored
      ? serializeSpecAttrs(textHost ?? {}, hostAuthored, attrOpts)
      : '';
  if (managedHost) {
    const sync = customPlacement
      ? `data-editor-dom-sync-reason="${customPlacement}"`
      : 'data-editor-dom-sync="true"';
    return `<span data-editor-node="text"${nodeKeyAttr} ${sync}${hostAttrs}>${inner}</span>`;
  }
  return needsHost && !markHost
    ? `<span data-editor-node="text"${nodeKeyAttr}${hostAttrs}>${inner}</span>`
    : inner;
}

export function renderWidgetToHtml(ctx: {
  readonly attrOpts: { readonly inertRemoteMedia?: boolean } | undefined;
  readonly childInsideInline: boolean;
  readonly childrenHtml: string;
  readonly el: ElementNode;
  readonly fallbackTag: string;
  readonly hasOwnWidgetComp: boolean;
  readonly isVoid: boolean;
  readonly options: UnifiedRenderOptions;
  readonly path: Path;
  readonly protectedAttrs: Record<string, string | undefined>;
  readonly spec: DOMElementSpecHint;
  readonly tag: string;
}): string {
  const {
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
  } = ctx;
  const isTablePart = /^(?:tr|td|th|tbody|thead|tfoot)$/.test(tag);
  const hostTag =
    !isTablePart && (hasOwnWidgetComp || VOID_TAGS.has(tag))
      ? fallbackTag
      : tag;
  const attrs = hasOwnWidgetComp
    ? serializeAttrs(
        undefined,
        undefined,
        isTablePart ? { display: 'contents' } : undefined,
        protectedAttrs,
        attrOpts
      )
    : serializeSpecAttrs(spec, protectedAttrs, attrOpts);
  if (/^(?:tr|tbody|thead|tfoot)$/.test(hostTag)) {
    return `<${hostTag}${attrs}>${childrenHtml}</${hostTag}>`;
  }
  const useSpanSlot =
    childInsideInline || /^(?:p|a|span|code|pre|h[1-6])$/.test(hostTag);
  const slotTag = useSpanSlot ? 'span' : 'div';
  const slotStyle = useSpanSlot ? '' : ' style="display:contents"';
  const ceAttr = options.readOnly ? ' contenteditable="false"' : '';
  const useTableBodySlot =
    (tag === 'table' || el.type === 'table') &&
    /^\s*<(?:tr|tbody|thead|tfoot|colgroup|caption)(?:[\s>/]|$)/i.test(
      childrenHtml
    );
  const label = options.externalTextLabels?.[el.type];
  const hasEditableContent = !isVoid && el.children.length > 0;
  const wrapContent = (extra: string) =>
    useTableBodySlot
      ? `<table style="display:contents"><tbody data-widget-content="true"${ceAttr}${extra}>${childrenHtml}</tbody></table>`
      : `<${slotTag} data-widget-content="true"${ceAttr}${extra}>${childrenHtml}</${slotTag}>`;
  let widgetStaticHtml = '';
  let contentEmbedded = false;
  if (typeof label === 'string') {
    widgetStaticHtml = `<span aria-label="${escapeHtmlAttr(label)}" contenteditable="false" data-editor-external-text="" data-editor-external-text-path="${path.join(',')}" data-foreign-surface="external-text" role="group" style="display:block"></span>`;
  } else if (options.renderWidgetStatic) {
    const raw = options.renderWidgetStatic(
      el,
      hasEditableContent ? childrenHtml : ''
    );
    if (raw !== undefined) {
      const sanitized = sanitizeCustom(raw, options);
      widgetStaticHtml = sanitized;
      const sanitizedChildren =
        hasEditableContent && childrenHtml
          ? sanitizeCustom(childrenHtml, options)
          : '';
      const firstIdx = sanitizedChildren
        ? sanitized.indexOf(sanitizedChildren)
        : -1;
      if (firstIdx !== -1) {
        const outTag = (h: string, i: number) =>
          i === 0 || h.lastIndexOf('<', i - 1) <= h.lastIndexOf('>', i - 1);
        let slotIdx =
          firstIdx === sanitized.lastIndexOf(sanitizedChildren) &&
          outTag(sanitized, firstIdx)
            ? firstIdx
            : -1;
        if (slotIdx === -1) {
          const probe = `${childrenHtml}<span data-static-content-slot="true"></span>`;
          const sanitizedProbe = sanitizeCustom(probe, options);
          const rp = options.renderWidgetStatic(el, probe);
          const sp = rp !== undefined ? sanitizeCustom(rp, options) : '';
          const hit = sanitizedProbe ? sp.indexOf(sanitizedProbe) : -1;
          if (hit !== -1 && outTag(sp, hit)) slotIdx = hit;
        }
        if (
          slotIdx !== -1 &&
          sanitized.slice(slotIdx, slotIdx + sanitizedChildren.length) ===
            sanitizedChildren
        ) {
          widgetStaticHtml = `${sanitized.slice(0, slotIdx)}${wrapContent(useTableBodySlot ? ' style="display:contents"' : slotStyle)}${sanitized.slice(slotIdx + sanitizedChildren.length)}`;
          contentEmbedded = true;
        }
      }
    }
  }
  const hideStaticContent =
    typeof label !== 'string' && Boolean(widgetStaticHtml) && !contentEmbedded;
  const hiddenAttrs = ` data-widget-static-hidden="true"${useSpanSlot ? '' : ' data-widget-static-prev-display="contents"'} hidden="" style="display:none"`;
  const contentHtml =
    hasEditableContent && !contentEmbedded
      ? wrapContent(
          hideStaticContent
            ? hiddenAttrs
            : useTableBodySlot
              ? ' style="display:contents"'
              : slotStyle
        )
      : '';
  return `<${hostTag}${attrs}><${slotTag} data-widget-portal="true"${widgetStaticHtml ? ' data-widget-static="true"' : ''}${isVoid ? ' contenteditable="false"' : ''}${slotStyle}>${widgetStaticHtml}</${slotTag}>${contentHtml}</${hostTag}>`;
}
