import { pathCompare } from '../core/clone';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import { facet, type Plugin } from '../core/facet';
import {
  contributionFacet,
  decorationFacet,
  domLeafSpecFacet,
  editOnlyFacet,
  renderStaticFacet,
  slotFacet,
} from '../core/facets';
import {
  defaultElementSpec,
  forEachInjectProp,
  INLINE_CONTENT_TAGS,
  isUnsafeCssValue,
  isUnsafeReactAttr,
  sanitizeTag,
  sanitizeUrl,
  VOID_TAGS,
} from '../core/render-spec';
import { EditorSchemaValidationError } from '../core/schema';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type TextNode,
} from '../core/types';
import {
  type HtmlRenderSpec,
  renderNodeToHtml,
  resolveSanitizedAttrs,
} from '../html/core-html';
import { sanitizeHtmlFragment } from '../html/static-html';
import {
  projectStaticInlineAuthoredDoc,
  collectStaticPendingMedia,
  hasPendingAuthoredSuggestions,
  readStaticPendingMediaAttributes,
  staticPendingMediaByEditor,
} from './authored';
import {
  createStaticDecorateNode,
  createStaticDecorateTextLeaf,
  decorationHost,
  renderStaticDecoratedHtml,
  renderStaticDecoratedText,
} from './decorate';
import {
  createStaticElement,
  invokeStaticComponent,
  renderStaticElementToHtml,
} from './element-writer';
import {
  collectComponentRenderers,
  compilePresentationKit,
  compileStaticKit,
  createStaticNodeKeyResolver,
  createStaticReadEditor,
  emptyStaticCompilation,
  isLiveEditor,
  isReactHookContextError,
  isRemoteMediaElement,
  memoFor,
  mergeAttributes,
  mergeStaticKits,
  prefixKey,
  readDocRootNodes,
  readEditorDoc,
  readEditorNodeAt,
  readEditorNodeKey,
  readEditorRootNodes,
  resolveStaticElementSpec,
  scopeStaticEditorToRoot,
  staticComponents,
  type StaticKit,
  staticKitFromEditor,
  staticRender,
  staticSources,
  staticView,
  stripEditOnlyInjects,
  stripWrapNodeChildrenSlot,
  toStaticReactProps,
  validateStaticDocument,
  withDocumentRead,
} from './kit';
import type {
  EditorStaticProps,
  RenderStaticHtmlDocumentOptions,
  RenderStaticHtmlOptions,
  SerializeStaticOptions,
  StaticHtmlDiagnostic,
  StaticHtmlResult,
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

function collectMarkConfigs(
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

function renderStaticLeaf(opts: {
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

const resolveRootKey = (el: ElementNode, slotName: string): string => {
  const rec = el as Record<string, unknown>;
  for (const f of ['childRoots', 'contentRoots'] as const) {
    const m = rec[f];
    if (
      m &&
      typeof m === 'object' &&
      Object.hasOwn(m, slotName) &&
      typeof (m as Record<string, unknown>)[slotName] === 'string'
    ) {
      return (m as Record<string, string>)[slotName];
    }
  }
  return slotName;
};

const getNamedRoots = (
  el: ElementNode
): Record<string, unknown> | undefined => {
  const rec = el as Record<string, unknown>;
  return rec.childRoots && typeof rec.childRoots === 'object'
    ? (rec.childRoots as Record<string, unknown>)
    : rec.contentRoots && typeof rec.contentRoots === 'object'
      ? (rec.contentRoots as Record<string, unknown>)
      : undefined;
};

/** Single shared static tree builder backing both `EditorStatic` and component-mode `serializeToHtml`. */
function buildStaticTree(opts: {
  readonly activeKit: StaticKit | undefined;
  readonly docForRead: DocumentValue;
  readonly editor: Editor | undefined;
  readonly emitElementEditorAttrs: boolean;
  readonly externalTextFallback?: SerializeStaticOptions['externalTextFallback'];
  readonly includeEditorAttrs?: boolean;
  readonly includeStringSpan?: boolean;
  readonly inert: boolean;
  readonly isSerializeMode?: boolean;
  readonly nodes: readonly Descendant[];
  readonly presentation: unknown;
  readonly rootEditorSource: Editor;
  readonly rootName: string;
}) {
  const {
    activeKit,
    docForRead,
    editor,
    emitElementEditorAttrs,
    externalTextFallback,
    includeEditorAttrs,
    includeStringSpan,
    inert,
    isSerializeMode = false,
    nodes,
    presentation,
    rootEditorSource,
    rootName,
  } = opts;
  const presentationKit = compilePresentationKit(presentation);
  const effectiveKit = stripEditOnlyInjects(
    mergeStaticKits(activeKit, presentationKit)
  );
  const drawingKit = presentation === undefined ? activeKit : presentationKit;
  const kitWithoutWrapSlots = stripWrapNodeChildrenSlot(effectiveKit);
  const drawingEditOnly = drawingKit?.plugins.getFacet(editOnlyFacet);
  const drawingSlots = drawingKit?.plugins.getFacet(slotFacet);
  const slotsFor = (name: string) =>
    drawingSlots
      ?.get(name)
      ?.filter(
        (s) =>
          !editOnly(drawingEditOnly, s.pluginKey, 'slots') &&
          (presentation === undefined || typeof s.component === 'function')
      );
  const wrapChildrenSlots = slotsFor('wrapNodeChildren');
  const afterSlots = slotsFor('afterNodeChildren') ?? [];
  const componentRenderers = collectComponentRenderers(
    presentation,
    activeKit,
    presentationKit
  );
  const drawingComponents = drawingKit
    ? staticComponents(drawingKit.plugins)
    : undefined;
  for (const key of drawingKit?.plugins.pluginOrder ?? []) {
    if (editOnly(drawingEditOnly, key, 'render')) {
      const target = drawingComponents?.get(key);
      for (const [k, c] of componentRenderers) {
        if (c === target) componentRenderers.delete(k);
      }
    }
  }
  const markConfigs = collectMarkConfigs(drawingKit);
  const documentKey = staticView(editor, docForRead, activeKit);
  const memo = !isSerializeMode && editor ? memoFor(editor) : undefined;
  const peers = Array.isArray(presentation) ? presentation : [presentation];
  const deps = [
    activeKit,
    ...peers,
    inert,
    includeStringSpan,
    externalTextFallback,
    docForRead.records,
    docForRead.meta,
  ];
  const scopedEditors = new Map<string, Editor>([[rootName, rootEditorSource]]);
  const decorators = new Map<
    string,
    ReturnType<typeof createStaticDecorateTextLeaf>
  >();
  const nodeDecorators = new Map<
    string,
    ReturnType<typeof createStaticDecorateNode>
  >();
  const intervals = new Map<string, StaticInterval[]>();

  const noteTargets = new Set<string>();
  if (
    activeKit?.plugins.pluginKeys.has('footnote') ||
    activeKit?.plugins.pluginKeys.has('footnoteReference')
  ) {
    const scanNotes = (items: readonly Descendant[], name = rootName) => {
      for (const n of items) {
        if (!isElementNode(n)) continue;
        if (typeof n.ref === 'string') {
          noteTargets.add(`${name}:${n.type}:${n.ref}`);
        }
        scanNotes(n.children, name);
      }
    };
    scanNotes(nodes);
    for (const [name, rNodes] of Object.entries(docForRead.roots ?? {})) {
      scanNotes(rNodes, name);
    }
  }

  const getReader = (r: string) => {
    const cached = scopedEditors.get(r);
    if (cached) return cached;
    const next = createStaticReadEditor(
      { ...docForRead, children: readDocRootNodes(docForRead, r) },
      effectiveKit,
      r
    );
    scopedEditors.set(r, next);
    return next;
  };
  const getDecor = (name: string, reader: Editor) => {
    if (!decorators.has(name)) {
      const items: StaticInterval[] = [];
      intervals.set(name, items);
      decorators.set(
        name,
        createStaticDecorateTextLeaf(
          reader,
          effectiveKit,
          presentation === undefined
            ? undefined
            : (presentationKit ?? emptyStaticCompilation()),
          items
        )
      );
    }
    return decorators.get(name);
  };
  const getNodeDecor = (name: string, reader: Editor) => {
    if (!nodeDecorators.has(name)) {
      nodeDecorators.set(
        name,
        createStaticDecorateNode(reader, effectiveKit, presentationKit)
      );
    }
    return nodeDecorators.get(name);
  };
  const reuse = (
    node: Descendant,
    nodeDeps: readonly unknown[],
    draw: () => StaticReactNode
  ): StaticReactNode => {
    if (!memo) return draw();
    const last = memo.get(node);
    if (
      last &&
      last.deps.length === nodeDeps.length &&
      nodeDeps.every((v, i) => Object.is(last.deps[i], v))
    ) {
      return last.result;
    }
    const res = draw();
    memo.set(node, { deps: nodeDeps, result: res });
    return res;
  };

  const renderNode = (
    node: Descendant,
    path: Path,
    pathKey: string,
    currentRoot = rootName,
    visited: ReadonlySet<string> = new Set([rootName]),
    prefix?: object,
    tableWidths?: unknown,
    insideInline = false
  ): StaticReactNode => {
    const activeReader = getReader(currentRoot);
    const decorate = getDecor(currentRoot, activeReader);
    const spans = decorate?.(node, path);
    if (isTextNode(node)) {
      const inline = intervals
        .get(currentRoot)
        ?.filter(
          ({ end, item, start }) =>
            !item.block &&
            pathCompare(start.path, path) <= 0 &&
            pathCompare(path, end.path) <= 0
        );
      const parent =
        !node.text.endsWith('\n') || path.length === 1
          ? undefined
          : readEditorNodeAt(activeReader, path.slice(0, -1));
      const extraBreak =
        !isSerializeMode &&
        node.text.endsWith('\n') &&
        (decorate || includeEditorAttrs !== false) &&
        parent &&
        isElementNode(parent) &&
        path.at(-1) === parent.children.length - 1;
      return reuse(
        node,
        [
          ...deps,
          pathKey,
          currentRoot,
          extraBreak,
          inline?.length ? inline : null,
          spans?.length ? JSON.stringify(spans) : null,
          node.authored ? documentKey : undefined,
        ],
        () => {
          const rendered = withDocumentRead(
            rootEditorSource === editor ? undefined : editor,
            () =>
              renderStaticLeaf({
                componentRenderers,
                decorateTextLeaf: spans ? () => spans : undefined,
                effectiveKit: drawingKit,
                includeEditorAttrs: emitElementEditorAttrs
                  ? true
                  : includeEditorAttrs === true,
                includeStringSpan,
                injectKit: effectiveKit,
                inline,
                key: pathKey,
                leaf: node,
                markConfigs,
                path,
                readEditor: activeReader,
                rootName: currentRoot,
              })
          );
          return extraBreak
            ? [
                rendered,
                createStaticElement(
                  'span',
                  { 'data-editor-prevent-deserialization': true },
                  '\n',
                  `${pathKey}.break`
                ),
              ]
            : rendered;
        }
      );
    }

    const el = node;
    let key = `${pathKey}:${el.type}`;
    const ext = externalTextFallback?.(el);
    if (ext !== undefined) {
      return isSerializeMode
        ? createStaticElement('pre', { 'data-external-text': 'true' }, ext, key)
        : createStaticElement(
            'span',
            { 'data-editor-external-text': 'true' },
            ext,
            key
          );
    }
    const comp = componentRenderers.get(el.type);
    if (
      !isSerializeMode &&
      !comp &&
      el.type === 'upload' &&
      effectiveKit?.plugins.getFacet(renderStaticFacet).has(el.type)
    ) {
      return null;
    }
    const remoteUrl = inert ? isRemoteMediaElement(el) : null;
    if (!isSerializeMode && inert && !comp && remoteUrl !== null) {
      return createStaticElement(
        'span',
        {
          'data-inert-remote-media': 'true',
          'data-inert-src': remoteUrl,
          'data-node-type': el.type,
        },
        typeof el.alt === 'string' && el.alt ? el.alt : remoteUrl,
        key
      );
    }

    const { kitElementFn, spec: resolvedSpec } = resolveStaticElementSpec({
      editor: activeReader,
      el,
      includeEditorAttrs,
      insideInline,
      kit: effectiveKit,
      kitWithoutWrapSlots,
      path,
      presentationKit,
      skipEditOnlyRender: !isSerializeMode,
    });
    const tagHint = sanitizeTag(
      resolvedSpec.tag,
      defaultElementSpec(el, { insideInline, schema: effectiveKit?.schema }).tag
    );
    const childInline = insideInline || INLINE_CONTENT_TAGS.has(tagHint);

    const renderList = (
      list: readonly Descendant[],
      from = 0
    ): StaticReactNode[] => {
      let prior = prefix;
      return list.map((child, idx) => {
        const out = renderNode(
          child,
          [...path, from + idx],
          `${key}.${from + idx}`,
          currentRoot,
          visited,
          prior,
          el.type === 'table' ? el.columnWidths : tableWidths,
          childInline
        );
        prior = prefixKey(child, prior);
        return out;
      });
    };
    const renderedChildren = renderList(el.children);

    const spec =
      !isSerializeMode &&
      (el.type === 'paragraph' || el.type === 'p') &&
      (comp || kitElementFn)
        ? resolvedSpec.className?.split(/\s+/).includes('editor-paragraph')
          ? resolvedSpec
          : {
              ...resolvedSpec,
              className: resolvedSpec.className
                ? `editor-paragraph ${resolvedSpec.className}`
                : 'editor-paragraph',
            }
        : resolvedSpec;

    const {
      className: specCls,
      style: specStyle,
      ...dynAttrs
    } = toStaticReactProps(spec.attrs, spec.className, spec.style);
    if (emitElementEditorAttrs) {
      for (const r of [
        'data-editor-node',
        'data-editor-path',
        'data-editor-root',
        'data-editor-selected',
        'data-editor-selection-mode',
        'data-node-type',
      ]) {
        delete dynAttrs[r];
      }
    }
    const isVoidEl = Boolean(effectiveKit?.schema.isVoid(el.type));
    if (emitElementEditorAttrs && isVoidEl) delete dynAttrs['data-editor-void'];
    if (emitElementEditorAttrs && inert) {
      delete dynAttrs['data-editor-inert-media'];
    }
    const pendingMedia = readStaticPendingMediaAttributes(rootEditorSource, el);
    if (pendingMedia || (emitElementEditorAttrs && inert)) {
      delete dynAttrs.src;
      delete dynAttrs.poster;
    }
    const elementAttrs: Record<string, unknown> = {
      ...(emitElementEditorAttrs
        ? {
            'data-editor-node': 'element',
            'data-editor-path': path.join(','),
            'data-editor-root': currentRoot,
            ...(isVoidEl ? { 'data-editor-void': 'true' } : {}),
            'data-node-type': el.type,
            ...(inert ? { 'data-editor-inert-media': '' } : {}),
          }
        : {}),
      ...(specCls !== undefined ? { className: specCls } : {}),
      ...pendingMedia,
      ...dynAttrs,
      ...(specStyle !== undefined ? { style: specStyle } : {}),
    };
    const drawingPlugins = drawingKit?.plugins;
    const pluginKey = drawingPlugins?.pluginKeys.has(el.type)
      ? el.type
      : drawingPlugins?.pluginOrder.find(
          (k) =>
            drawingPlugins.pluginOptions.get(k)?.type === el.type ||
            (comp && drawingComponents?.get(k) === comp)
        );
    if (drawingPlugins && pluginKey) {
      const attrs = staticRender(drawingPlugins, pluginKey).attributes;
      mergeAttributes(
        elementAttrs,
        typeof attrs === 'function'
          ? attrs({
              attributes: elementAttrs,
              editor: activeReader,
              element: el,
              path,
            })
          : attrs,
        true
      );
    }
    const nodeDeco = getNodeDecor(currentRoot, activeReader)?.(el, path);
    if (nodeDeco) {
      mergeAttributes(
        elementAttrs,
        toStaticReactProps(nodeDeco.attrs, nodeDeco.className, undefined)
      );
    }
    key += `:${Object.keys(elementAttrs).join(',')}`;
    const readsDoc =
      (drawingPlugins &&
        pluginKey &&
        staticRender(drawingPlugins, pluginKey).readsDocument) ??
      el.type === 'toc';
    const noteTarget =
      el.type === 'footnoteReference'
        ? 'footnoteDefinition'
        : 'footnoteReference';
    const namedRoots = getNamedRoots(el);

    return reuse(
      node,
      [
        ...deps,
        currentRoot,
        key,
        prefix,
        tableWidths,
        comp,
        ...renderedChildren,
        readsDoc || namedRoots ? documentKey : undefined,
        typeof el.ref === 'string' &&
          noteTargets.has(`${currentRoot}:${noteTarget}:${el.ref}`),
        elementAttrs['data-editor-authored-groups'],
      ],
      () => {
        let wrapped: StaticReactNode = renderedChildren;
        for (const slot of wrapChildrenSlots ?? []) {
          const fn = slot.component as
            | (((p: Record<string, unknown>) => unknown) & {
                domSpec?: (c: {
                  editor: unknown;
                  element: ElementNode;
                  path: Path;
                }) => unknown;
              })
            | undefined;
          if (typeof fn !== 'function') continue;
          let handled = false;
          try {
            const wp = {
              attributes: elementAttrs,
              children: wrapped,
              editor: activeReader,
              element: el,
              path,
            };
            const inner = fn(wp);
            if (typeof inner === 'function') {
              const out = (inner as (p: Record<string, unknown>) => unknown)(
                wp
              );
              if (out != null) {
                wrapped = out as StaticReactNode;
                handled = true;
              }
            }
          } catch {
            // Fall through to domSpec
          }
          if (!handled && typeof fn.domSpec === 'function') {
            try {
              const domWrappers = fn.domSpec({
                editor: activeReader,
                element: el,
                path,
              });
              if (Array.isArray(domWrappers)) {
                for (let i = domWrappers.length - 1; i >= 0; i -= 1) {
                  const w = domWrappers[i] as {
                    attrs?: Record<string, string | undefined>;
                    className?: string;
                    style?: Record<string, string | number | undefined>;
                    tag?: string;
                  };
                  if (
                    w &&
                    typeof w.tag === 'string' &&
                    !VOID_TAGS.has(sanitizeTag(w.tag, 'div'))
                  ) {
                    wrapped = createStaticElement(
                      sanitizeTag(w.tag, 'div'),
                      toStaticReactProps(w.attrs, w.className, w.style),
                      wrapped
                    );
                  }
                }
              }
            } catch {
              // Ignore
            }
          }
        }
        const specWrappers = spec.wrappers ?? [];
        for (let i = specWrappers.length - 1; i >= 0; i -= 1) {
          const w = specWrappers[i];
          const wTag = sanitizeTag(w.tag, 'div');
          if (!VOID_TAGS.has(wTag)) {
            wrapped = createStaticElement(
              wTag,
              toStaticReactProps(w.attrs, w.className, w.style),
              wrapped
            );
          }
        }
        const wrappedChildren = afterSlots.length
          ? [
              wrapped,
              ...afterSlots.map((slot) =>
                createStaticElement(
                  slot.component,
                  { editor: activeReader, element: el, path },
                  undefined,
                  `${key}.after.${slot.pluginKey}`
                )
              ),
            ]
          : wrapped;

        let extraRoots: StaticReactNode[] | undefined;
        if (comp || namedRoots) {
          const renderRange = (range?: { from?: number; to?: number }) => {
            if (
              !range ||
              (range.from === undefined && range.to === undefined)
            ) {
              return wrappedChildren;
            }
            const from = Math.max(0, range.from ?? 0);
            const to = Math.min(
              el.children.length - 1,
              range.to ?? el.children.length - 1
            );
            return to < from
              ? null
              : renderList(el.children.slice(from, to + 1), from);
          };
          const slots = {
            children: renderRange,
            contentBoundary: (o?: {
              children?: unknown;
              mounted?: boolean;
              renderPlaceholder?: () => unknown;
              scope?: {
                from?: number;
                to?: number;
                type?: 'children' | 'self';
              };
            }) =>
              o?.mounted === false
                ? typeof o.renderPlaceholder === 'function'
                  ? o.renderPlaceholder()
                  : null
                : o?.children !== undefined
                  ? o.children
                  : o?.scope?.type === 'children'
                    ? renderRange({ from: o.scope.from, to: o.scope.to })
                    : wrappedChildren,
            contentRoot: (slotName: string) => {
              if (typeof slotName !== 'string' || !slotName) return null;
              const rk = resolveRootKey(el, slotName);
              if (!rk || visited.has(rk)) return null;
              const rNodes = readDocRootNodes(docForRead, rk);
              if (!rNodes.length) return null;
              const nextVisited = new Set(visited);
              nextVisited.add(rk);
              return createStaticElement(
                'div',
                { 'data-editor-content-root': rk },
                rNodes.map((child, idx) =>
                  renderNode(
                    child,
                    [idx],
                    `${key}.r.${rk}.${idx}`,
                    rk,
                    nextVisited
                  )
                ),
                `${key}.r.${rk}`
              );
            },
            externalText: ({
              fallback,
            }: {
              fallback?: (c: StaticReactNode) => StaticReactNode;
            }) => (fallback ? fallback(wrappedChildren) : wrappedChildren),
          };
          if (comp) {
            const compProps = {
              attributes: elementAttrs,
              children: wrappedChildren,
              editor: activeReader,
              element: el,
              path,
              slots,
            };
            if (!isSerializeMode) {
              return createStaticElement(comp, compProps, wrappedChildren, key);
            }
            try {
              return invokeStaticComponent(comp, compProps) as StaticReactNode;
            } catch (error) {
              if (!isReactHookContextError(error)) throw error;
            }
          }
          if (namedRoots) {
            extraRoots = Object.keys(namedRoots).map(slots.contentRoot);
          }
        }

        if (isSerializeMode) {
          const customStatic = effectiveKit?.plugins
            .getFacet(renderStaticFacet)
            .get(el.type);
          if (customStatic) {
            const rendered = customStatic.render(
              el,
              renderStaticElementToHtml(wrappedChildren, {
                inertRemoteMedia: inert,
              }),
              customStatic.options
            );
            if (typeof rendered === 'string') {
              return createStaticElement(
                'div',
                {
                  dangerouslySetInnerHTML: { __html: rendered },
                  style: { display: 'contents' },
                },
                undefined,
                key
              );
            }
          }
        }

        const tag =
          emitElementEditorAttrs &&
          includeEditorAttrs !== false &&
          !kitElementFn &&
          (el.type === 'paragraph' || el.type === 'p')
            ? 'div'
            : tagHint;
        if (tag === 'a' && typeof el.url === 'string' && !elementAttrs.href) {
          const safeHref = sanitizeUrl(el.url);
          if (safeHref !== null) elementAttrs.href = safeHref;
        }
        if (VOID_TAGS.has(tag)) {
          return extraRoots
            ? createStaticElement(
                'div',
                elementAttrs,
                [
                  createStaticElement(tag, {}, undefined, `${key}.void`),
                  ...extraRoots,
                ],
                key
              )
            : createStaticElement(tag, elementAttrs, undefined, key);
        }
        return createStaticElement(
          tag,
          elementAttrs,
          extraRoots ? [wrappedChildren, ...extraRoots] : wrappedChildren,
          key
        );
      }
    );
  };

  let prefix: object | undefined;
  const tree = nodes.map((node, i) => {
    const rendered = renderNode(
      node,
      [i],
      String(i),
      rootName,
      undefined,
      prefix
    );
    prefix = prefixKey(node, prefix);
    const blocks = intervals
      .get(rootName)
      ?.filter(
        ({ end, item, start }) =>
          item.block && start.path[0] <= i && end.path[0] >= i
      );
    if (!blocks?.length) return rendered;
    const fold = blocks.find(({ item }) => item.kind === 'replace');
    const widgets = blocks.filter(({ item }) => item.kind === 'widget');
    return [
      ...widgets
        .filter(({ item }) => (item.side ?? 1) < 0)
        .map(({ item }) => decorationHost(item)),
      fold
        ? fold.start.path[0] === i
          ? decorationHost(fold.item)
          : null
        : rendered,
      ...widgets
        .filter(({ item }) => (item.side ?? 1) >= 0)
        .map(({ item }) => decorationHost(item)),
    ];
  });

  return { drawingKit, tree };
}

/** Server-safe React component that statically renders a Plate document without DOM state. */
export function EditorStatic({
  children: _children,
  className,
  document: docProp,
  editor,
  externalTextFallback,
  fragment,
  includeEditorAttrs,
  includeStringSpan,
  inertRemoteMedia,
  kit: kitProp,
  presentation,
  readOnly: _readOnly,
  renderWidgetStatic: _renderWidgetStatic,
  resolveKey: _resolveKey,
  root,
  value,
  widgetTypes: _widgetTypes,
  ...props
}: EditorStaticProps): StaticReactElement {
  const source = fragment ?? value ?? docProp ?? editor;
  if (fragment && docProp) {
    throw new TypeError('Pass either fragment or document');
  }
  const rootName = root ?? editor?.state?.root ?? 'main';
  let activeKit = kitProp ?? (editor ? staticKitFromEditor(editor) : undefined);
  let docForRead: DocumentValue = { children: [] };
  let nodes: readonly Descendant[] = [];
  if (Array.isArray(source)) {
    nodes = source;
    docForRead = { children: source };
  } else if (isLiveEditor(source)) {
    activeKit ??= staticKitFromEditor(source);
    docForRead = readEditorDoc(source);
    nodes = readEditorRootNodes(source, root);
  } else if (source && typeof source === 'object' && 'children' in source) {
    docForRead = source;
    nodes = readDocRootNodes(source, root);
  }
  if (activeKit && (fragment || docProp)) {
    validateStaticDocument(activeKit, docForRead, Boolean(fragment));
  }
  const rootEditorSource =
    editor && !fragment && !value && !docProp
      ? editor
      : staticView(editor, docForRead, activeKit);
  const { drawingKit, tree } = buildStaticTree({
    activeKit,
    docForRead,
    editor,
    emitElementEditorAttrs: true,
    externalTextFallback,
    includeEditorAttrs,
    includeStringSpan,
    inert: inertRemoteMedia === true,
    nodes,
    presentation,
    rootEditorSource,
    rootName,
  });
  const contentAttrs: Record<string, unknown> = {
    className: drawingKit ? 'editor-editor' : undefined,
  };
  if (drawingKit) {
    for (const key of drawingKit.plugins.pluginOrder) {
      if (drawingKit.plugins.pluginOptions.get(key)?.enabled !== false) {
        mergeAttributes(
          contentAttrs,
          staticRender(drawingKit.plugins, key).contentAttributes
        );
      }
    }
  }
  mergeAttributes(contentAttrs, { ...props, className });
  return createStaticElement(
    'div',
    {
      ...contentAttrs,
      'data-editor': 'true',
      'data-editor-node': 'value',
      'data-editor-static': 'true',
    },
    tree
  );
}

/**
 * 100% DOM-free and React-free static HTML serializer sharing `core/render-spec.ts`
 * and `html/core-html.ts` directly on the headless path, and the single pure-element
 * writer when custom static views are present.
 */
export function serializeToHtml(
  source: Editor | DocumentValue | readonly Descendant[],
  options: SerializeStaticOptions = {}
): string {
  let { kit, readOnly, resolveKey } = options;
  if (!kit && options.plugins?.length) {
    kit = compileStaticKit(options.plugins as readonly Plugin[]);
  }
  let editorRef = options.editor;
  let docForRead: DocumentValue;
  let nodes: readonly Descendant[];
  if (Array.isArray(source)) {
    nodes = source;
    docForRead = { children: source };
    editorRef ??= createStaticReadEditor(docForRead, kit);
  } else if (isLiveEditor(source)) {
    editorRef = source;
    docForRead = readEditorDoc(source);
    nodes = readEditorRootNodes(source, options.root);
    kit ??= staticKitFromEditor(source);
    readOnly ??= source.state.readOnly;
    if (options.includeEditorAttrs && !resolveKey) {
      resolveKey = (n) =>
        readEditorNodeKey(source, n) ?? (0 as unknown as NodeKey);
    }
  } else {
    docForRead = source as DocumentValue;
    editorRef ??= createStaticReadEditor(docForRead, kit);
    nodes = readDocRootNodes(docForRead, options.root);
  }
  editorRef = scopeStaticEditorToRoot(editorRef, options.root);

  const componentRenderers = collectComponentRenderers(
    options.presentation,
    kit
  );
  const wrapSlots = kit?.plugins.getFacet(slotFacet).get('wrapNodeChildren');
  const staticKit = stripEditOnlyInjects(kit);
  const markConfigs = collectMarkConfigs(staticKit);
  const inertRemoteMedia = options.inertRemoteMedia === true;

  // Headless fast path: emit straight from html/core-html.ts with zero fake React elements.
  if (!componentRenderers.size && !wrapSlots?.length && !markConfigs.size) {
    const sanitizeCustomHtml = inertRemoteMedia
      ? (raw: string) => sanitizeHtmlFragment(raw, { inertRemoteMedia: true })
      : sanitizeHtmlFragment;
    const staticDecorateTextLeaf = createStaticDecorateTextLeaf(editorRef, kit);
    const staticDecorateNode = createStaticDecorateNode(editorRef, kit);
    const domSpec: HtmlRenderSpec | undefined =
      staticDecorateTextLeaf || staticDecorateNode
        ? {
            ...(staticDecorateTextLeaf
              ? {
                  decorateTextLeaf: staticDecorateTextLeaf,
                  renderText: renderStaticDecoratedHtml,
                }
              : {}),
            ...(staticDecorateNode
              ? {
                  element: (el, path) =>
                    resolveStaticElementSpec({
                      editor: editorRef,
                      el,
                      includeEditorAttrs: options.includeEditorAttrs === true,
                      insideInline: Boolean(
                        staticKit?.schema.isInline(el.type)
                      ),
                      kit: staticKit,
                      nodeDeco: staticDecorateNode(el, path),
                      path,
                    }).spec,
                }
              : {}),
          }
        : undefined;
    let html = '';
    for (let i = 0; i < nodes.length; i += 1) {
      html += renderNodeToHtml(
        nodes[i],
        [i],
        {
          ...(domSpec ? { domSpec } : {}),
          editor: editorRef,
          externalTextFallback: options.externalTextFallback,
          includeEditorAttrs: options.includeEditorAttrs === true,
          inertRemoteMedia,
          plugins: staticKit?.plugins,
          readOnly,
          renderWidgetStatic: options.renderWidgetStatic,
          resolveKey,
          sanitizeCustomHtml,
          schema: staticKit?.schema,
          widgetTypes: options.widgetTypes,
        },
        false,
        false
      );
    }
    return html;
  }

  const rootEditorSource = editorRef ?? createStaticReadEditor(docForRead, kit);
  const { tree } = buildStaticTree({
    activeKit: kit,
    docForRead,
    editor: editorRef,
    emitElementEditorAttrs: false,
    externalTextFallback: options.externalTextFallback,
    includeEditorAttrs: options.includeEditorAttrs === true,
    inert: inertRemoteMedia,
    isSerializeMode: true,
    nodes,
    presentation: options.presentation,
    rootEditorSource,
    rootName: options.root ?? 'main',
  });
  return renderStaticElementToHtml(tree, { inertRemoteMedia });
}

function renderStaticHtmlSync(
  source: Editor | DocumentValue | readonly Descendant[],
  options?: RenderStaticHtmlOptions | RenderStaticHtmlDocumentOptions
): StaticHtmlResult {
  if (
    options !== undefined &&
    (!options || typeof options !== 'object' || Array.isArray(options))
  ) {
    throw new TypeError('options must be an object');
  }
  if (options?.props !== undefined) {
    if (
      !options.props ||
      typeof options.props !== 'object' ||
      Array.isArray(options.props)
    ) {
      throw new TypeError('props must be an object');
    }
    for (const k of [
      'document',
      'editor',
      'fragment',
      'presentation',
      'inertRemoteMedia',
    ]) {
      if (options.props[k] !== undefined) {
        throw new TypeError(`Cannot pass "${k}" through props`);
      }
    }
  }
  if (
    options?.presentation !== undefined &&
    !Array.isArray(options.presentation)
  ) {
    throw new TypeError('presentation must be a plugin array');
  }
  if (!source || typeof source !== 'object') {
    throw new EditorSchemaValidationError('Expected a document');
  }
  const live = isLiveEditor(source);
  if (
    live &&
    (options?.plugins !== undefined || options?.schema !== undefined)
  ) {
    throw new TypeError('plugins and schema require a detached document');
  }
  if (!live && options?.document !== undefined) {
    throw new TypeError('document requires a live editor');
  }
  if (options?.document === null) {
    throw new EditorSchemaValidationError('Expected a document');
  }

  const overrideDoc = options?.document;
  let effectiveSource: Editor | DocumentValue | readonly Descendant[] =
    overrideDoc ?? source;
  const effectiveKit =
    options?.kit ??
    (live ? staticKitFromEditor(source) : undefined) ??
    (Array.isArray(options?.plugins)
      ? compileStaticKit(options.plugins as readonly Plugin[], options.schema)
      : undefined);

  const resolvedDoc: DocumentValue = Array.isArray(effectiveSource)
    ? { children: effectiveSource }
    : isLiveEditor(effectiveSource)
      ? readEditorDoc(effectiveSource)
      : (effectiveSource as DocumentValue);

  if (effectiveKit && !live) validateStaticDocument(effectiveKit, resolvedDoc);
  const hasPending = hasPendingAuthoredSuggestions(resolvedDoc);
  const proj =
    options?.projection === 'accepted'
      ? 'accepted'
      : options?.projection === 'proposed'
        ? 'proposed'
        : undefined;
  if (hasPending && !proj) {
    throw new TypeError(
      'renderStaticHtml requires an explicit projection ("accepted" or "proposed") when the document has pending authored suggestions.'
    );
  }
  if (proj) {
    effectiveSource =
      typeof options?.projectDocument === 'function'
        ? options.projectDocument(resolvedDoc, proj)
        : projectStaticInlineAuthoredDoc(resolvedDoc, proj);
  }

  const sourceEditor = live ? source : undefined;
  const pendingMediaMap =
    proj === 'proposed'
      ? collectStaticPendingMedia(sourceEditor, resolvedDoc, effectiveKit)
      : null;
  const diagnostics: StaticHtmlDiagnostic[] = [];
  if (hasPending && proj) {
    diagnostics.push({
      code: 'authored-lossy-projection',
      impact: 'lossy',
      message: 'Export projects authored changes into plain content.',
      severity: 'warning',
    });
  }

  const peers = compilePresentationKit(options?.presentation);
  if (options?.presentation && effectiveKit) {
    const used = new Set<string>();
    const scan = (items: readonly Descendant[]) => {
      for (const n of items) {
        if (isElementNode(n)) {
          used.add(n.type);
          scan(n.children);
        } else for (const k of Object.keys(n)) if (k !== 'text') used.add(k);
      }
    };
    scan(resolvedDoc.children);
    for (const c of Object.values(resolvedDoc.roots ?? {})) scan(c);
    const effEo = effectiveKit.plugins.getFacet(editOnlyFacet);
    const effComps = staticComponents(effectiveKit.plugins);
    const effSlots = effectiveKit.plugins.getFacet(slotFacet);
    const peerComps = peers ? staticComponents(peers.plugins) : undefined;
    const peerSlots = peers?.plugins.getFacet(slotFacet);
    for (const key of effectiveKit.plugins.pluginOrder) {
      const optsType = effectiveKit.plugins.pluginOptions.get(key)?.type;
      const nodeType = typeof optsType === 'string' ? optsType : key;
      const missingComp =
        !editOnly(effEo, key, 'component') &&
        (used.has(key) || used.has(nodeType)) &&
        (effComps.has(key) || effComps.has(nodeType)) &&
        !peerComps?.has(key) &&
        !peerComps?.has(nodeType);
      const missingSlot =
        !editOnly(effEo, key, 'slots') &&
        ['afterNodeChildren', 'wrapNodeChildren'].some(
          (name) =>
            effSlots.get(name)?.some((s) => s.pluginKey === key) &&
            !(
              peers?.plugins.pluginKeys.has(key) &&
              peerSlots
                ?.get(name)
                ?.some(
                  (s) =>
                    s.pluginKey === key && typeof s.component === 'function'
                )
            )
        );
      if (missingComp || missingSlot) {
        diagnostics.push({
          code: 'missing-static-presentation',
          message: `Missing static presentation for ${key}`,
          plugin: key,
          severity: 'warning',
        });
      }
    }
  }

  const effSlots = effectiveKit?.plugins.getFacet(slotFacet);
  const effComps = effectiveKit
    ? staticComponents(effectiveKit.plugins)
    : undefined;
  const effDecor = effectiveKit?.plugins.getFacet(decorationFacet);
  const effRenderStatic = effectiveKit?.plugins.getFacet(renderStaticFacet);
  const rich =
    effectiveKit?.plugins.pluginKeys.has('paragraphBorder') ||
    options?.presentation !== undefined ||
    options?.props !== undefined ||
    Boolean(effComps?.size) ||
    Boolean(effDecor?.length) ||
    effectiveKit?.plugins.pluginOrder.some(
      (k) => Object.keys(staticRender(effectiveKit.plugins, k)).length > 0
    ) ||
    effSlots?.has('wrapNodeChildren') ||
    effSlots?.has('afterNodeChildren');

  const peerComps = peers ? staticComponents(peers.plugins) : undefined;
  const component =
    options?.component ??
    (rich &&
    !options?.renderWidgetStatic &&
    (!effRenderStatic?.size ||
      (peerComps && [...effRenderStatic.keys()].every((t) => peerComps.has(t))))
      ? EditorStatic
      : undefined);

  const renderMarkup = options?.renderToStaticMarkup;
  if (
    typeof component === 'function' ||
    (component && typeof component === 'object')
  ) {
    const canReuse = Boolean(sourceEditor) && effectiveSource === source;
    let detached: Editor | undefined;
    let staticEditor: Editor;
    if (canReuse && sourceEditor) {
      staticEditor = sourceEditor;
    } else {
      const init = Array.isArray(effectiveSource)
        ? { children: effectiveSource }
        : isLiveEditor(effectiveSource)
          ? readEditorDoc(effectiveSource)
          : (effectiveSource as DocumentValue);
      detached = createStaticReadEditor(
        init,
        effectiveKit ??
          (options?.schema
            ? compileStaticKit([], options.schema)
            : emptyStaticCompilation())
      );
      staticEditor = detached;
      if (sourceEditor && overrideDoc) {
        staticSources.set(staticEditor, sourceEditor);
      }
    }
    if (pendingMediaMap) {
      staticPendingMediaByEditor.set(staticEditor, pendingMediaMap);
    }
    const rootElement = createStaticElement(component, {
      ...(options?.props && typeof options.props === 'object'
        ? options.props
        : {}),
      editor: staticEditor,
      externalTextFallback: options?.externalTextFallback,
      includeEditorAttrs: options?.includeEditorAttrs ?? false,
      inertRemoteMedia: options?.inertRemoteMedia,
      ...(options?.presentation !== undefined
        ? { presentation: options.presentation }
        : {}),
      ...(effectiveKit && !detached && !canReuse ? { kit: effectiveKit } : {}),
      root: options?.root,
    });
    try {
      const guard = overrideDoc ? sourceEditor : undefined;
      const data = renderMarkup
        ? sanitizeHtmlFragment(
            withDocumentRead(guard, () => renderMarkup(rootElement)),
            { inertRemoteMedia: options?.inertRemoteMedia }
          )
        : withDocumentRead(guard, () =>
            renderStaticElementToHtml(rootElement, {
              inertRemoteMedia: options?.inertRemoteMedia,
            })
          );
      return { data, diagnostics };
    } catch (error) {
      if (!isReactHookContextError(error)) throw error;
    } finally {
      if (pendingMediaMap) staticPendingMediaByEditor.delete(staticEditor);
      if (detached) staticSources.delete(detached);
      detached?.destroy?.();
    }
  }

  const serializedInner = serializeToHtml(effectiveSource, {
    ...options,
    ...(sourceEditor ? { editor: sourceEditor } : {}),
    ...(effectiveKit ? { kit: effectiveKit } : {}),
    includeEditorAttrs:
      options?.includeEditorAttrs ?? Boolean(rich || options?.includeInk),
    resolveKey: options?.resolveKey ?? createStaticNodeKeyResolver(),
  });
  return {
    data: `<div data-editor="true" data-editor-node="value">${serializedInner}</div>`,
    diagnostics,
  };
}

/** Asynchronously renders an editor, document, or node list into static HTML. */
export function renderStaticHtml(
  source: Editor,
  options?: RenderStaticHtmlOptions
): Promise<StaticHtmlResult>;
export function renderStaticHtml(
  source: DocumentValue | readonly Descendant[],
  options?: RenderStaticHtmlDocumentOptions
): Promise<StaticHtmlResult>;
export function renderStaticHtml(
  source: Editor | DocumentValue | readonly Descendant[],
  options?: RenderStaticHtmlOptions | RenderStaticHtmlDocumentOptions
): Promise<StaticHtmlResult> {
  try {
    const rendered = Promise.resolve(renderStaticHtmlSync(source, options));
    if (
      !options?.includeInk ||
      !isLiveEditor(source) ||
      options.document ||
      options.projection ||
      options.root
    ) {
      return rendered;
    }
    const overlayStaticHtml = facet(source, contributionFacet).find(
      (c) => c.id === 'ink.overlayStaticHtml'
    )?.value as ((ed: Editor, html: string) => string) | undefined;
    return typeof overlayStaticHtml === 'function'
      ? rendered.then((res) => ({
          ...res,
          data: overlayStaticHtml(source, res.data),
        }))
      : rendered;
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error))
    );
  }
}
