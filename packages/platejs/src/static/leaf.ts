import type { HtmlRenderSpec } from '../core/dom-html-shared';
import type { Editor } from '../core/editor-types';
import { domLeafSpecFacet } from '../core/facets';
import {
  forEachInjectProp,
  isUnsafeCssValue,
  isUnsafeReactAttr,
  resolveSanitizedAttrs,
  sanitizeTag,
  VOID_TAGS,
} from '../core/render-spec';
import type { Path, TextNode } from '../core/types';
import { renderStaticDecoratedText } from './decorate';
import { createStaticElement } from './element-writer';
import {
  mergeAttributes,
  type StaticKit,
  staticRender,
  toStaticReactProps,
} from './kit';
import type {
  StaticInterval,
  StaticReactElement,
  StaticReactNode,
} from './types';

interface MarkConfig {
  readonly attributes?:
    | Readonly<Record<string, unknown>>
    | ((ctx: Record<string, unknown>) => unknown);
  readonly leafAttributes?: unknown;
  readonly leafComponent?: unknown;
  readonly placement: 'leaf' | 'text';
  readonly textAttributes?: unknown;
}

const LEAF_MARKS: ReadonlyArray<readonly [string, string | null]> = [
  ['code', 'code'],
  ['bold', 'strong'],
  ['italic', 'em'],
  ['underline', 'u'],
  ['strikethrough', 's'],
  ['highlight', 'mark'],
  ['kbd', 'kbd'],
  ['subscript', 'sub'],
  ['superscript', 'sup'],
  ['script', null],
];
const BUILTIN_MARKS = new Set(LEAF_MARKS.map(([k]) => k));
const DIRECT_STRING_TAGS = new Set(['code', 'kbd', 'mark', 'sub', 'sup']);

export function collectMarkConfigs(
  kit: StaticKit | undefined
): Map<string, MarkConfig> {
  const configs = new Map<string, MarkConfig>();
  if (!kit) return configs;
  for (const key of kit.plugins.pluginOrder) {
    const r = staticRender(kit.plugins, key);
    const m =
      r.mark && typeof r.mark === 'object'
        ? (r.mark as Record<string, unknown>)
        : undefined;
    const attributes =
      r.attributes &&
      (typeof r.attributes === 'object' || typeof r.attributes === 'function')
        ? (r.attributes as MarkConfig['attributes'])
        : undefined;
    if (
      attributes ||
      m?.leafAttributes ||
      m?.textAttributes ||
      m?.leafComponent ||
      m?.placement !== undefined
    ) {
      configs.set(key, {
        ...(attributes ? { attributes } : {}),
        ...(m?.leafAttributes ? { leafAttributes: m.leafAttributes } : {}),
        ...(m?.leafComponent ? { leafComponent: m.leafComponent } : {}),
        placement: m?.placement === 'text' ? 'text' : 'leaf',
        ...(m?.textAttributes ? { textAttributes: m.textAttributes } : {}),
      });
    }
  }
  return configs;
}

/** One text with its marks, spans and injected attributes. */
export function renderStaticLeaf(opts: {
  readonly componentRenderers?: ReadonlyMap<string, unknown>;
  readonly decorateTextLeaf?: HtmlRenderSpec['decorateTextLeaf'];
  readonly effectiveKit?: StaticKit;
  readonly includeEditorAttrs?: boolean;
  readonly includeStringSpan?: boolean;
  readonly injectKit?: StaticKit;
  readonly inline?: readonly StaticInterval[];
  readonly key: string;
  readonly leaf: TextNode;
  readonly markConfigs: ReadonlyMap<string, MarkConfig>;
  readonly path: Path;
  readonly readEditor?: Editor;
  readonly rootName: string;
}): StaticReactElement {
  const {
    componentRenderers,
    decorateTextLeaf,
    effectiveKit,
    includeEditorAttrs = true,
    includeStringSpan,
    injectKit = effectiveKit,
    inline,
    key,
    leaf,
    markConfigs,
    path,
    readEditor,
    rootName,
  } = opts;
  const decoratedSpans = decorateTextLeaf?.(leaf, path);
  const rawTextNode: StaticReactNode =
    decoratedSpans?.length || inline?.length
      ? renderStaticDecoratedText(
          leaf.text,
          decoratedSpans ?? [],
          key,
          includeStringSpan,
          inline,
          path
        )
      : includeStringSpan
        ? createStaticElement(
            'span',
            {
              'data-editor-end': leaf.text.length,
              'data-editor-start': 0,
              'data-editor-string': 'true',
            },
            leaf.text || '\uFEFF',
            `${key}.s`
          )
        : leaf.text;

  const leafRec = leaf as Readonly<Record<string, unknown>>;
  const textAttrs: Record<string, unknown> = {};
  const leafAttrs: Record<string, unknown> = {};
  const sanitized = (h: {
    attrs?: Readonly<Record<string, string | undefined>>;
    className?: string;
    style?: Readonly<Record<string, string | number | undefined>>;
  }) => {
    const safe = resolveSanitizedAttrs(h.attrs, h.className, h.style);
    if (!safe.attrs.size && !safe.className && !safe.style) return undefined;
    const a: Record<string, string> = {};
    for (const { name, value } of safe.attrs.values()) a[name] = value;
    if (safe.style) a.style = safe.style;
    return toStaticReactProps(a, safe.className, undefined);
  };

  const leafSpecByTag = new Map<string, Record<string, unknown>>();
  for (const resolve of injectKit?.plugins.getFacet(domLeafSpecFacet) ?? []) {
    const owner = (resolve as { __ownerKey?: string }).__ownerKey;
    const hasOwner = Boolean(owner && componentRenderers?.has(owner));
    const hint = resolve(leaf, leaf, path, true);
    if (!hint || typeof hint !== 'object') continue;
    const hintTags = hint.tags ?? [];
    if (hasOwner && hintTags.length) continue;
    mergeAttributes(leafAttrs, sanitized(hint));
    if (hasOwner) continue;
    for (const t of hintTags) {
      const safeTag = sanitizeTag(typeof t === 'string' ? t : t.tag, 'span');
      if (VOID_TAGS.has(safeTag)) continue;
      const tp = typeof t === 'string' ? {} : (sanitized(t) ?? {});
      if (
        !(safeTag === 'span' && !Object.keys(tp).length) &&
        !leafSpecByTag.has(safeTag)
      ) {
        leafSpecByTag.set(safeTag, tp);
      }
    }
  }

  const active: Array<{
    cfg?: MarkConfig;
    comp?: unknown;
    fallbackTag: string | null;
    markKey: string;
  }> = [];
  for (const [markKey, fb] of LEAF_MARKS) {
    const val = leafRec[markKey];
    if (val == null || val === false) continue;
    const rk =
      markKey === 'script'
        ? val === 'sub'
          ? 'subscript'
          : val === 'sup'
            ? 'superscript'
            : markKey
        : markKey;
    active.push({
      cfg:
        markConfigs.get(markKey) ??
        (rk !== markKey ? markConfigs.get(rk) : undefined),
      comp:
        componentRenderers?.get(markKey) ??
        (rk !== markKey ? componentRenderers?.get(rk) : undefined),
      fallbackTag:
        markKey === 'script'
          ? val === 'sub' || val === 'sup'
            ? val
            : null
          : fb,
      markKey,
    });
  }
  for (const [k, v] of Object.entries(leafRec)) {
    if (
      v == null ||
      v === false ||
      k === 'text' ||
      BUILTIN_MARKS.has(k) ||
      effectiveKit?.schema?.element?.(k)
    ) {
      continue;
    }
    const comp = componentRenderers?.get(k);
    const cfg = markConfigs.get(k);
    if (comp || cfg) active.push({ cfg, comp, fallbackTag: null, markKey: k });
  }

  for (const item of active) {
    for (const [attrs, cfg, defaults] of [
      [leafAttrs, item.cfg?.leafAttributes, { 'data-editor-leaf': true }],
      [textAttrs, item.cfg?.textAttributes, { 'data-editor-node': 'text' }],
    ] as const) {
      mergeAttributes(
        attrs,
        typeof cfg === 'function'
          ? cfg({
              attributes: { ...defaults, ...attrs },
              editor: readEditor,
              leaf,
              path,
              text: leaf,
            })
          : cfg
      );
    }
  }

  const wrap = (
    cur: StaticReactNode,
    markKey: string,
    comp: unknown,
    tag: string | null,
    extra: Readonly<Record<string, unknown>> | undefined,
    suffix: string
  ): StaticReactNode =>
    comp
      ? createStaticElement(
          comp,
          {
            attributes: extra ? { ...extra } : {},
            editor: readEditor,
            leaf,
            text: leaf,
          },
          cur,
          `${key}.${suffix}.${markKey}`
        )
      : tag
        ? createStaticElement(
            tag,
            extra ? { ...extra } : {},
            cur,
            `${key}.${suffix}.${markKey}`
          )
        : cur;

  const firstLeaf = active.find(
    (i) =>
      Boolean(i.cfg?.leafComponent) ||
      (i.cfg?.placement !== 'text' && Boolean(i.comp || i.fallbackTag))
  );
  const directStr =
    includeEditorAttrs &&
    !includeStringSpan &&
    !(decoratedSpans?.length || inline?.length) &&
    firstLeaf &&
    !firstLeaf.cfg?.leafComponent &&
    firstLeaf.fallbackTag &&
    DIRECT_STRING_TAGS.has(firstLeaf.fallbackTag)
      ? firstLeaf
      : undefined;
  let leafInner: StaticReactNode =
    !includeEditorAttrs || includeStringSpan || directStr
      ? rawTextNode
      : createStaticElement(
          'span',
          { 'data-editor-string': 'true' },
          rawTextNode,
          `${key}.str`
        );

  const markAttrs = (
    raw: MarkConfig['attributes'],
    base?: Readonly<Record<string, unknown>>
  ) => {
    const out: Record<string, unknown> = base ? { ...base } : {};
    mergeAttributes(
      out,
      typeof raw === 'function'
        ? raw({ attributes: out, editor: readEditor, leaf, path, text: leaf })
        : raw
    );
    return Object.keys(out).length ? out : undefined;
  };

  let deferredStrTag: string | null = null;
  for (const item of active) {
    if (item.cfg?.leafComponent) {
      leafInner = wrap(
        leafInner,
        item.markKey,
        item.cfg.leafComponent,
        null,
        undefined,
        'lc'
      );
    }
    if (item.comp && item.fallbackTag) leafSpecByTag.delete(item.fallbackTag);
    if (item.cfg?.placement !== 'text') {
      const existing =
        !item.comp && item.fallbackTag
          ? leafSpecByTag.get(item.fallbackTag)
          : undefined;
      if (existing) {
        if (item === directStr) deferredStrTag = item.fallbackTag;
        mergeAttributes(existing, markAttrs(item.cfg?.attributes));
      } else {
        leafInner = wrap(
          leafInner,
          item.markKey,
          item.comp,
          item.fallbackTag,
          markAttrs(
            item.cfg?.attributes,
            item === directStr ? { 'data-editor-string': 'true' } : undefined
          ),
          'm'
        );
      }
    }
  }
  for (const [tag, rawProps] of leafSpecByTag) {
    leafInner = createStaticElement(
      tag,
      deferredStrTag === tag
        ? { 'data-editor-string': 'true', ...rawProps }
        : rawProps,
      leafInner,
      `${key}.ds.${tag}`
    );
  }

  const style: Record<string, string> = {};
  for (const prop of ['color', 'backgroundColor'] as const) {
    const v = leaf[prop];
    if (typeof v === 'string' && !isUnsafeCssValue(v)) style[prop] = v;
  }
  if (injectKit) {
    forEachInjectProp(
      injectKit.plugins,
      injectKit.schema,
      leaf,
      path,
      false,
      true,
      readEditor,
      () => textAttrs,
      (k, v) => {
        if (k !== 'ref' && !isUnsafeReactAttr(k)) {
          mergeAttributes(textAttrs, { [k]: v }, true);
        }
      }
    );
  }
  const outerStyle = { ...(textAttrs.style as object), ...style };
  if (leafAttrs.style && typeof leafAttrs.style === 'object') {
    const kept = Object.fromEntries(
      Object.entries(leafAttrs.style as Record<string, unknown>).filter(
        ([k]) => !(k in outerStyle)
      )
    );
    if (Object.keys(kept).length) leafAttrs.style = kept;
    else delete leafAttrs.style;
  }

  let textInner: StaticReactNode = createStaticElement(
    'span',
    {
      ...(includeEditorAttrs ? { 'data-editor-leaf': 'true' } : {}),
      ...leafAttrs,
    },
    leafInner,
    `${key}.leaf`
  );
  for (const item of active) {
    if (item.cfg?.placement === 'text') {
      textInner = wrap(
        textInner,
        item.markKey,
        item.comp,
        item.fallbackTag,
        markAttrs(item.cfg.attributes),
        'tm'
      );
    }
  }
  return createStaticElement(
    'span',
    {
      ...(includeEditorAttrs
        ? {
            'data-editor-node': 'text',
            'data-editor-path': path.join(','),
            'data-editor-root': rootName,
          }
        : {}),
      ...textAttrs,
      ...(Object.keys(outerStyle).length ? { style: outerStyle } : {}),
    },
    textInner,
    key
  );
}
