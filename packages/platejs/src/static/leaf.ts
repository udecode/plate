import type { Editor } from '../core/editor-types';
import { domLeafSpecFacet } from '../core/facets';
import {
  forEachInjectProp,
  isUnsafeCssValue,
  isUnsafeReactAttr,
  sanitizeTag,
  VOID_TAGS,
} from '../core/render-spec';
import type { Path, TextNode } from '../core/types';
import { type HtmlRenderSpec, resolveSanitizedAttrs } from '../html/core-html';
import { renderStaticDecoratedText } from './decorate';
import {
  createStaticElement,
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

interface StaticMarkRenderConfig {
  readonly attributes?:
    | Readonly<Record<string, unknown>>
    | ((ctx: Record<string, unknown>) => unknown);
  readonly leafAttributes?: unknown;
  readonly leafComponent?: (props: Record<string, unknown>) => unknown;
  readonly placement: 'leaf' | 'text';
  readonly textAttributes?: unknown;
}

export function collectStaticMarkRenderConfigs(
  kit: StaticKit | undefined
): Map<string, StaticMarkRenderConfig> {
  const configs = new Map<string, StaticMarkRenderConfig>();
  if (!kit) return configs;
  for (const key of kit.plugins.pluginOrder) {
    const renderObj = staticRender(kit.plugins, key);
    const markCfg =
      renderObj.mark && typeof renderObj.mark === 'object'
        ? (renderObj.mark as Record<string, unknown>)
        : undefined;
    const attributes =
      renderObj.attributes &&
      (typeof renderObj.attributes === 'object' ||
        typeof renderObj.attributes === 'function')
        ? (renderObj.attributes as StaticMarkRenderConfig['attributes'])
        : undefined;
    const leafAttributes = markCfg?.leafAttributes;
    const textAttributes = markCfg?.textAttributes;
    const leafComponent =
      typeof markCfg?.leafComponent === 'function'
        ? (markCfg.leafComponent as (props: Record<string, unknown>) => unknown)
        : undefined;
    const placement = markCfg?.placement === 'text' ? 'text' : 'leaf';
    if (
      attributes ||
      leafAttributes ||
      textAttributes ||
      leafComponent ||
      markCfg?.placement !== undefined
    ) {
      configs.set(key, {
        ...(attributes ? { attributes } : {}),
        ...(leafAttributes ? { leafAttributes } : {}),
        ...(leafComponent ? { leafComponent } : {}),
        placement,
        ...(textAttributes ? { textAttributes } : {}),
      });
    }
  }
  return configs;
}

const STATIC_LEAF_MARK_ORDER: ReadonlyArray<
  readonly [markKey: string, fallbackTag: string | null]
> = [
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

const BUILTIN_STATIC_LEAF_KEYS = new Set(
  STATIC_LEAF_MARK_ORDER.map(([markKey]) => markKey)
);

const DIRECT_STRING_MARK_TAGS = new Set(['code', 'kbd', 'mark', 'sub', 'sup']);

export function renderStaticTextLeafElement(
  leaf: TextNode,
  path: Path,
  rootName: string,
  key: string,
  decorateTextLeaf?: HtmlRenderSpec['decorateTextLeaf'],
  componentRenderers?: ReadonlyMap<
    string,
    (props: Record<string, unknown>) => unknown
  >,
  effectiveKit?: StaticKit,
  readEditor?: Editor,
  includeStringSpan?: boolean,
  includeEditorAttrs = true,
  inline?: readonly StaticInterval[],
  injectKit: StaticKit | undefined = effectiveKit
): StaticReactElement {
  const decoratedSpans = decorateTextLeaf
    ? decorateTextLeaf(leaf, path)
    : undefined;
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
              'data-editor-string': 'true',
              'data-editor-start': 0,
              'data-editor-end': leaf.text.length,
            },
            leaf.text.length > 0 ? leaf.text : '\uFEFF',
            `${key}.s`
          )
        : leaf.text;
  const leafRec = leaf as Readonly<Record<string, unknown>>;
  const markConfigs = collectStaticMarkRenderConfigs(effectiveKit);
  const textAttrs: Record<string, unknown> = {};
  const leafAttrs: Record<string, unknown> = {};
  const sanitizedProps = (h: {
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly style?: Readonly<Record<string, string | number | undefined>>;
  }) => {
    const safe = resolveSanitizedAttrs(h.attrs, h.className, h.style);
    if (!safe.attrs.size && !safe.className && !safe.style) return undefined;
    const attrs: Record<string, string> = {};
    for (const { name, value } of safe.attrs.values()) attrs[name] = value;
    if (safe.style) attrs.style = safe.style;
    return toStaticReactProps(attrs, safe.className, undefined);
  };
  const leafSpecByTag = new Map<string, Record<string, unknown>>();
  for (const resolve of injectKit?.plugins.getFacet(domLeafSpecFacet) ?? []) {
    const ownerKey = (resolve as { __ownerKey?: string }).__ownerKey;
    const hasOwnerComp = Boolean(ownerKey && componentRenderers?.has(ownerKey));
    const hint = resolve(leaf, leaf, path, true);
    if (!hint || typeof hint !== 'object') continue;
    const hintTags = hint.tags ?? [];
    if (hasOwnerComp && hintTags.length > 0) continue;
    mergeAttributes(leafAttrs, sanitizedProps(hint));
    if (hasOwnerComp) continue;
    for (const t of hintTags) {
      const safeTag = sanitizeTag(typeof t === 'string' ? t : t.tag, 'span');
      if (VOID_TAGS.has(safeTag)) continue;
      const tagProps = typeof t === 'string' ? {} : (sanitizedProps(t) ?? {});
      if (safeTag === 'span' && !Object.keys(tagProps).length) continue;
      if (!leafSpecByTag.has(safeTag)) leafSpecByTag.set(safeTag, tagProps);
    }
  }

  const activeMarkKeys: Array<{
    readonly comp?: (props: Record<string, unknown>) => unknown;
    readonly cfg?: StaticMarkRenderConfig;
    readonly fallbackTag: string | null;
    readonly markKey: string;
  }> = [];

  for (const [markKey, fallbackTag] of STATIC_LEAF_MARK_ORDER) {
    const val = leafRec[markKey];
    if (val == null || val === false) continue;
    const resolvedKey =
      markKey === 'script'
        ? val === 'sub'
          ? 'subscript'
          : val === 'sup'
            ? 'superscript'
            : markKey
        : markKey;
    const comp =
      componentRenderers?.get(markKey) ??
      (resolvedKey !== markKey
        ? componentRenderers?.get(resolvedKey)
        : undefined);
    const cfg =
      markConfigs.get(markKey) ??
      (resolvedKey !== markKey ? markConfigs.get(resolvedKey) : undefined);
    const tag =
      markKey === 'script'
        ? val === 'sub' || val === 'sup'
          ? val
          : null
        : fallbackTag;
    activeMarkKeys.push({ cfg, comp, fallbackTag: tag, markKey });
  }
  for (const [leafKey, leafVal] of Object.entries(leafRec)) {
    if (
      leafVal == null ||
      leafVal === false ||
      leafKey === 'text' ||
      BUILTIN_STATIC_LEAF_KEYS.has(leafKey)
    ) {
      continue;
    }
    const comp = componentRenderers?.get(leafKey);
    const cfg = markConfigs.get(leafKey);
    if (!comp && !cfg) continue;
    if (effectiveKit?.schema?.element?.(leafKey)) continue;
    activeMarkKeys.push({ cfg, comp, fallbackTag: null, markKey: leafKey });
  }

  for (const item of activeMarkKeys) {
    for (const [attrs, config, defaults] of [
      [leafAttrs, item.cfg?.leafAttributes, { 'data-editor-leaf': true }],
      [textAttrs, item.cfg?.textAttributes, { 'data-editor-node': 'text' }],
    ] as const) {
      mergeAttributes(
        attrs,
        typeof config === 'function'
          ? config({
              attributes: { ...defaults, ...attrs },
              editor: readEditor,
              leaf,
              text: leaf,
              path,
            })
          : config
      );
    }
  }

  const wrapMark = (
    current: StaticReactNode,
    markKey: string,
    comp: ((props: Record<string, unknown>) => unknown) | undefined,
    fallbackTag: string | null,
    extraAttrs: Readonly<Record<string, unknown>> | undefined,
    suffix: string
  ): StaticReactNode => {
    if (comp) {
      return createStaticElement(
        comp,
        {
          attributes: extraAttrs ? { ...extraAttrs } : {},
          editor: readEditor,
          leaf,
          text: leaf,
        },
        current,
        `${key}.${suffix}.${markKey}`
      );
    }
    if (fallbackTag) {
      return createStaticElement(
        fallbackTag,
        extraAttrs ? { ...extraAttrs } : {},
        current,
        `${key}.${suffix}.${markKey}`
      );
    }
    return current;
  };

  const firstLeafMark = activeMarkKeys.find(
    (item) =>
      Boolean(item.cfg?.leafComponent) ||
      (item.cfg?.placement !== 'text' && Boolean(item.comp || item.fallbackTag))
  );
  const directStringMark =
    includeEditorAttrs &&
    !includeStringSpan &&
    !(decoratedSpans?.length || inline?.length) &&
    firstLeafMark &&
    !firstLeafMark.cfg?.leafComponent &&
    firstLeafMark.fallbackTag !== null &&
    DIRECT_STRING_MARK_TAGS.has(firstLeafMark.fallbackTag)
      ? firstLeafMark
      : undefined;

  let leafInner: StaticReactNode =
    !includeEditorAttrs || includeStringSpan || directStringMark
      ? rawTextNode
      : createStaticElement(
          'span',
          { 'data-editor-string': 'true' },
          rawTextNode,
          `${key}.str`
        );

  const resolveMarkAttributes = (
    raw: StaticMarkRenderConfig['attributes'],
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

  let deferredDirectStringTag: string | null = null;
  for (const item of activeMarkKeys) {
    if (item.cfg?.leafComponent) {
      leafInner = wrapMark(
        leafInner,
        item.markKey,
        item.cfg.leafComponent,
        null,
        undefined,
        'lc'
      );
    }
    if (item.comp && item.fallbackTag !== null) {
      leafSpecByTag.delete(item.fallbackTag);
    }
    if (item.cfg?.placement !== 'text') {
      const existingTagProps =
        !item.comp && item.fallbackTag !== null
          ? leafSpecByTag.get(item.fallbackTag)
          : undefined;
      if (existingTagProps) {
        if (item === directStringMark) {
          deferredDirectStringTag = item.fallbackTag;
        }
        const extra = resolveMarkAttributes(item.cfg?.attributes);
        if (extra) {
          mergeAttributes(existingTagProps, extra);
        }
      } else {
        leafInner = wrapMark(
          leafInner,
          item.markKey,
          item.comp,
          item.fallbackTag,
          resolveMarkAttributes(
            item.cfg?.attributes,
            item === directStringMark
              ? { 'data-editor-string': 'true' }
              : undefined
          ),
          'm'
        );
      }
    }
  }

  for (const [tag, rawProps] of leafSpecByTag) {
    const props =
      deferredDirectStringTag === tag
        ? { 'data-editor-string': 'true', ...rawProps }
        : rawProps;
    leafInner = createStaticElement(tag, props, leafInner, `${key}.ds.${tag}`);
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

  for (const item of activeMarkKeys) {
    if (item.cfg?.placement === 'text') {
      textInner = wrapMark(
        textInner,
        item.markKey,
        item.comp,
        item.fallbackTag,
        resolveMarkAttributes(item.cfg.attributes),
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
