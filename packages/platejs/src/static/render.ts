import {
  contributionFacet,
  decorationFacet,
  type DocumentJSON,
  domElementSpecFacet,
  domLeafSpecFacet,
  type DOMSpec,
  type Editor,
  injectFacet,
  isElementNode,
  isTextNode,
  type Mapping,
  type NodeJSON,
  type NodeKey,
  type Plugin,
  renderStaticFacet,
  reviewFacet,
  type ReviewSource,
  type Span,
  type TextNode,
} from '../core';
import { isObj, isString } from '../core/plugin-utils';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import type { HtmlRenderSpec } from '../html/engine/render';
import * as RS from '../html/engine/spec';
import { sanitizeHtmlFragment, serializeHtmlAttrs } from '../html/engine/write';
import {
  collectStaticPendingMedia,
  hasPendingAuthoredSuggestions,
  projectStaticInlineAuthoredDoc,
  staticPendingMediaByEditor,
} from './authored';
import {
  createStaticDecorateNode,
  createStaticDecorateTextLeaf,
  type LeafDecorationSpan,
  renderStaticDecoratedHtml,
} from './decorate';
import {
  createStaticElement,
  renderStaticElementToHtml,
} from './element-writer';
import {
  collectComponentRenderers,
  compilePresentationKit,
  compileStaticKit,
  createStaticNodeKeyResolver,
  createStaticReadEditor,
  EditorSchemaValidationError,
  emptyStaticCompilation,
  isLiveEditor,
  isReactHookContextError,
  isRemoteMediaElement,
  mergeAttributes,
  readDocRootNodes,
  readEditorDoc,
  readEditorNodeKey,
  readEditorRootNodes,
  resolveStaticElementSpec,
  scopeStaticEditorToRoot,
  staticComponents,
  type StaticKit,
  staticKitFromEditor,
  staticRender,
  staticRootOf,
  staticSources,
  staticView,
  stripEditOnlyInjects,
  validateStaticDocument,
  withDocumentRead,
} from './kit';
import { collectMarkConfigs } from './leaf';
import { buildStaticTree } from './tree';
import type {
  EditorStaticProps,
  RenderStaticHtmlDocumentOptions,
  RenderStaticHtmlOptions,
  SerializeStaticOptions,
  StaticHtmlDiagnostic,
  StaticHtmlResult,
  StaticPath,
  StaticReactElement,
} from './types';

type Descendant = NodeJSON;
type DocumentValue = DocumentJSON;
type Path = StaticPath;
const { BLOCK_PHRASING_TAGS, isPlainTextLeaf, LEAF_MARK_TAGS } = RS;

interface HeadlessOpts {
  readonly domSpec?: HtmlRenderSpec;
  readonly editor?: Editor;
  readonly externalTextFallback?: SerializeStaticOptions['externalTextFallback'];
  readonly includeEditorAttrs: boolean;
  readonly inertRemoteMedia: boolean;
  readonly kit?: StaticKit;
  readonly readOnly?: boolean;
  readonly renderWidgetStatic?: SerializeStaticOptions['renderWidgetStatic'];
  readonly resolveKey?: (node: Descendant) => NodeKey;
}

function renderHeadlessLeaf(
  leaf: TextNode,
  path: Path,
  opts: HeadlessOpts
): string {
  const raw = leaf.text;
  const { domSpec, includeEditorAttrs, kit } = opts;
  const plugins = kit?.plugins;
  const leafDrawMap = plugins?.getFacet(domLeafSpecFacet);
  const deco = domSpec?.decorateTextLeaf?.(leaf, path);
  let inner =
    deco?.length && domSpec?.renderText
      ? domSpec.renderText(raw, deco, new Set())
      : escapeHtmlText(raw);
  const hasCustom = Boolean(domSpec?.leaf || leafDrawMap?.size);
  if (isPlainTextLeaf(leaf) && !hasCustom) {
    if (!includeEditorAttrs) return inner;
    const key = opts.resolveKey?.(leaf);
    const kAttr =
      key != null
        ? ` data-editor-node-key="${escapeHtmlAttr(String(key))}"`
        : '';
    return `<span data-editor-node="text"${kAttr}${raw ? ' data-editor-string="true"' : ''}>${inner}</span>`;
  }
  let style: Record<string, string | number | undefined> | undefined;
  for (const k of ['color', 'backgroundColor'] as const) {
    if (isString(leaf[k])) (style ??= {})[k] = leaf[k];
  }
  const tags: Array<{ attrs: string; tag: string }> = [];
  const seen = new Set<string>();
  if (leafDrawMap) {
    for (const [markName, { renderer }] of leafDrawMap) {
      const val = leaf[markName];
      if (val === undefined || val === null || val === false) continue;
      const drawn = renderer(val, leaf);
      if (!drawn) continue;
      const safe = RS.sanitizeTag(drawn.tag, 'span');
      if (!RS.VOID_TAGS.has(safe) && !seen.has(safe)) {
        seen.add(safe);
        tags.push({ attrs: serializeHtmlAttrs(drawn.attrs), tag: safe });
      }
    }
  }
  if (domSpec?.leaf) {
    const drawn = domSpec.leaf(leaf, leaf, path, opts.readOnly ?? true);
    if (drawn) {
      const safe = RS.sanitizeTag(drawn.tag, 'span');
      if (!RS.VOID_TAGS.has(safe) && !seen.has(safe)) {
        seen.add(safe);
        tags.push({ attrs: serializeHtmlAttrs(drawn.attrs), tag: safe });
      }
    }
  }
  for (let i = LEAF_MARK_TAGS.length - 1; i >= 0; i -= 1) {
    const [k, tag] = LEAF_MARK_TAGS[i];
    if (leaf[k] != null && leaf[k] !== false && !seen.has(tag)) {
      seen.add(tag);
      tags.unshift({ attrs: '', tag });
    }
  }
  if (leaf.kbd && !seen.has('kbd')) {
    seen.add('kbd');
    tags.unshift({ attrs: '', tag: 'kbd' });
  }
  if (
    (leaf.script === 'sub' || leaf.script === 'sup') &&
    !seen.has(leaf.script)
  ) {
    seen.add(leaf.script);
    tags.unshift({ attrs: '', tag: leaf.script });
  }
  if (includeEditorAttrs && raw) {
    inner = `<span data-editor-string="true">${inner}</span>`;
  }
  for (const { attrs, tag } of tags) {
    inner = `<${tag}${attrs}>${inner}</${tag}>`;
  }
  if (style) {
    inner = `<span${serializeHtmlAttrs(
      undefined,
      undefined,
      style,
      includeEditorAttrs ? { 'data-editor-leaf': 'true' } : undefined
    )}>${inner}</span>`;
  }
  if (!includeEditorAttrs) return inner;
  const key = opts.resolveKey?.(leaf);
  const kAttr =
    key != null ? ` data-editor-node-key="${escapeHtmlAttr(String(key))}"` : '';
  return `<span data-editor-node="text"${kAttr}>${inner}</span>`;
}

function renderHeadlessNode(
  node: Descendant,
  path: Path,
  opts: HeadlessOpts,
  insideInline = false
): string {
  if (isTextNode(node)) return renderHeadlessLeaf(node, path, opts);
  const ext = opts.externalTextFallback?.(node);
  if (ext !== undefined) {
    return `<pre data-external-text="true">${escapeHtmlText(ext)}</pre>`;
  }
  const { domSpec, includeEditorAttrs, inertRemoteMedia, kit } = opts;
  const plugins = kit?.plugins;
  const schema = kit?.schema;
  const remoteUrl = inertRemoteMedia ? isRemoteMediaElement(node) : null;
  if (remoteUrl !== null) {
    const label =
      typeof node.alt === 'string' && node.alt ? node.alt : remoteUrl;
    return `<span data-inert-remote-media="true" data-inert-src="${escapeHtmlAttr(remoteUrl)}" data-node-type="${escapeHtmlAttr(node.type)}">${escapeHtmlText(label)}</span>`;
  }
  const ownDraw = plugins?.getFacet(domElementSpecFacet).get(node.type);
  const base: DOMSpec =
    domSpec?.element?.(node, path) ??
    ownDraw?.renderer(node) ??
    RS.defaultElementSpec(node, {
      includeEditorAttrs,
      insideInline,
      schema,
    });
  const spec = (plugins?.getFacet(injectFacet) ?? []).reduce<DOMSpec>(
    (acc, change) => change(node, acc),
    base
  );
  const nodeIsInline = schema?.nodes.get(node.type)?.inline === true;
  const nodeIsVoid = schema?.nodes.get(node.type)?.void === true;
  const fb = insideInline || nodeIsInline ? 'span' : 'div';
  const tag = RS.sanitizeTag(spec.tag, fb);
  const childInline =
    insideInline ||
    BLOCK_PHRASING_TAGS.has(tag) ||
    RS.INLINE_CONTENT_TAGS.has(tag) ||
    nodeIsInline;
  const kids = node.children
    .map((c, i) => renderHeadlessNode(c, [...path, i], opts, childInline))
    .join('');

  const customStatic = plugins?.getFacet(renderStaticFacet).get(node.type);
  const customHtml =
    customStatic || opts.renderWidgetStatic
      ? customStatic
        ? customStatic.render(node, kids, customStatic.options)
        : opts.renderWidgetStatic?.(node, kids)
      : undefined;
  if (typeof customHtml === 'string') {
    return sanitizeHtmlFragment(customHtml, { inertRemoteMedia });
  }

  const key = includeEditorAttrs ? opts.resolveKey?.(node) : undefined;
  const prot: Record<string, string | undefined> | undefined =
    includeEditorAttrs
      ? {
          'data-editor-node': 'element',
          ...(key != null && { 'data-editor-node-key': String(key) }),
          ...(nodeIsVoid && { 'data-editor-void': 'true' }),
          'data-node-type': node.type,
        }
      : undefined;
  const extraAttrs: Record<string, string | undefined> = { ...spec.attrs };
  if (tag === 'a' && typeof node.url === 'string' && !extraAttrs.href) {
    const safeHref = RS.sanitizeUrl(node.url);
    if (safeHref !== null) extraAttrs.href = safeHref;
  }
  const attrs = serializeHtmlAttrs(extraAttrs, undefined, undefined, prot, {
    inertRemoteMedia,
  });
  if (RS.VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
  return `<${tag}${attrs}>${kids}</${tag}>`;
}

function serializeStaticHeadless(
  source: Editor | DocumentValue | readonly Descendant[],
  options: SerializeStaticOptions = {}
): string {
  let { kit, readOnly, resolveKey } = options as SerializeStaticOptions & {
    kit?: StaticKit;
  };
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
    readOnly ??= source.readOnly;
    if (options.includeEditorAttrs && !resolveKey) {
      resolveKey = (n) =>
        readEditorNodeKey(source, n) ?? (`static_0` as NodeKey);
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
  const staticKit = stripEditOnlyInjects(kit);
  const markConfigs = collectMarkConfigs(staticKit);
  const inertRemoteMedia = options.inertRemoteMedia === true;

  if (!componentRenderers.size && !markConfigs.size) {
    const staticDecorateTextLeaf = createStaticDecorateTextLeaf(
      editorRef,
      kit,
      undefined,
      options.root
    );
    const staticDecorateNode = createStaticDecorateNode(
      editorRef,
      kit,
      undefined,
      options.root
    );
    const domSpec: HtmlRenderSpec | undefined =
      staticDecorateTextLeaf || staticDecorateNode
        ? {
            ...(staticDecorateTextLeaf
              ? {
                  decorateTextLeaf: staticDecorateTextLeaf,
                  renderText: (raw, decos, seen) =>
                    renderStaticDecoratedHtml(
                      raw,
                      decos as readonly LeafDecorationSpan[],
                      seen
                    ),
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
                        staticKit?.schema.nodes.get(el.type)?.inline
                      ),
                      kit: staticKit,
                      nodeDeco: staticDecorateNode(el, path),
                      path,
                    }).spec,
                }
              : {}),
          }
        : undefined;
    const nodeOpts: HeadlessOpts = {
      domSpec,
      editor: editorRef,
      externalTextFallback: options.externalTextFallback,
      includeEditorAttrs: options.includeEditorAttrs === true,
      inertRemoteMedia,
      kit: staticKit,
      readOnly,
      renderWidgetStatic: options.renderWidgetStatic,
      resolveKey,
    };
    return nodes
      .map((node, i) => renderHeadlessNode(node, [i], nodeOpts))
      .join('');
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
    renderWidgetStatic: options.renderWidgetStatic,
    rootEditorSource,
    rootName: options.root ?? 'main',
  });
  return renderStaticElementToHtml(tree, { inertRemoteMedia });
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
  renderWidgetStatic,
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
  const rootName = root ?? staticRootOf(editor);
  let activeKit =
    (kitProp as StaticKit | undefined) ??
    (editor ? staticKitFromEditor(editor) : undefined);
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
    renderWidgetStatic,
    rootEditorSource,
    rootName,
  });
  const contentAttrs: Record<string, unknown> = {
    className: drawingKit ? 'editor-editor' : undefined,
  };
  if (drawingKit) {
    for (const key of drawingKit.plugins.keys) {
      if (drawingKit.plugins.options.get(key)?.enabled !== false) {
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

function assertStaticCall(
  source: Editor | DocumentValue | readonly Descendant[],
  options?: RenderStaticHtmlOptions | RenderStaticHtmlDocumentOptions
): void {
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
  const pres = options?.presentation;
  if (
    pres !== undefined &&
    !Array.isArray(pres) &&
    !(isObj(pres) && typeof pres.key === 'string' && 'component' in pres)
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
}

/** Plugins whose component or slot `presentation` does not draw, although `doc` uses them. */
function findMissingPresentation(
  { plugins }: StaticKit,
  peers: StaticKit | undefined,
  doc: DocumentValue
): StaticHtmlDiagnostic[] {
  const used = new Set<string>();
  const scan = (items: readonly Descendant[]) => {
    for (const node of items) {
      if (isElementNode(node)) {
        used.add(node.type);
        scan(node.children);
      } else {
        for (const key of Object.keys(node)) if (key !== 'text') used.add(key);
      }
    }
  };
  scan(doc.children);
  for (const root of Object.values(doc.roots ?? {})) scan(root);
  const components = staticComponents(plugins);
  const peerComponents = peers ? staticComponents(peers.plugins) : undefined;

  return [...plugins.keys]
    .filter((key) => {
      const given = plugins.options.get(key)?.type;
      const names = [key, typeof given === 'string' ? given : key];
      return (
        names.some((name) => used.has(name)) &&
        names.some((name) => components.has(name)) &&
        !names.some((name) => peerComponents?.has(name))
      );
    })
    .map((key) => ({
      code: 'missing-static-presentation',
      message: `Missing static presentation for ${key}`,
      plugin: key,
      severity: 'warning',
    }));
}

type InkOverlay = (
  editor: Editor,
  html: string,
  options: Readonly<{
    projection?: Readonly<{
      document: DocumentValue;
      fromBase?: (target: Span) => Mapping;
    }>;
    root: string;
    /** Every root with words in the HTML: `root`, and those that its blocks show inside of them. */
    roots: ReadonlySet<string>;
  }>
) => string;

/** What lays ink over the HTML. It throws where the ink would be left out and nobody would know. */
function inkOverlayOf(kits: ReadonlyArray<StaticKit | undefined>): InkOverlay {
  for (const kit of kits) {
    const found = kit?.plugins
      .getFacet(contributionFacet)
      .find(({ id }) => id === 'ink.overlayStaticHtml')?.value;
    if (typeof found === 'function') return found as InkOverlay;
  }
  throw new TypeError(
    "renderStaticHtml needs InkExportPlugin from 'platejs/ink/export' among the plugins to include ink."
  );
}

function renderStaticHtmlSync(
  source: Editor | DocumentValue | readonly Descendant[],
  options?: RenderStaticHtmlOptions | RenderStaticHtmlDocumentOptions
): StaticHtmlResult {
  assertStaticCall(source, options);
  const live = isLiveEditor(source);
  const overrideDoc = options?.document;
  let effectiveSource: Editor | DocumentValue | readonly Descendant[] =
    overrideDoc ?? source;
  const effectiveKit =
    (options?.kit as StaticKit | undefined) ??
    (live ? staticKitFromEditor(source) : undefined) ??
    (Array.isArray(options?.plugins)
      ? compileStaticKit(options.plugins as readonly Plugin[], options.schema)
      : undefined);

  const resolvedDoc: DocumentValue = Array.isArray(effectiveSource)
    ? { children: effectiveSource }
    : isLiveEditor(effectiveSource)
      ? readEditorDoc(effectiveSource)
      : (effectiveSource as DocumentValue);
  const root =
    options?.root ?? staticRootOf(live && !overrideDoc ? source : undefined);

  if (effectiveKit && !live) validateStaticDocument(effectiveKit, resolvedDoc);
  const sourceEditor = live ? source : undefined;
  const inkKit = sourceEditor
    ? staticKitFromEditor(sourceEditor)
    : effectiveKit;
  const overlayInk = options?.includeInk
    ? inkOverlayOf([inkKit, effectiveKit])
    : undefined;
  if (overlayInk && Array.isArray(overrideDoc ?? source)) {
    throw new TypeError(
      'renderStaticHtml cannot include ink with a list of nodes, because ink is in the records of a document. Pass a DocumentJSON or a live editor.'
    );
  }
  const reviewSource = sourceEditor
    ? (sourceEditor.plugins.getFacet(reviewFacet) ??
      (sourceEditor.plugins
        .getFacet(contributionFacet)
        .find(({ id }) => id === 'authored.changes')?.value as
        | ReviewSource
        | undefined))
    : undefined;
  const liveLedger =
    sourceEditor && reviewSource
      ? reviewSource(sourceEditor)?.ledger
      : undefined;
  let hasLedgerPending = false;
  if (liveLedger) {
    for (const proposal of liveLedger.proposals()) {
      if (proposal.status === 'pending' && proposal.changes.length > 0) {
        hasLedgerPending = true;
        break;
      }
    }
  }
  const hasPending =
    hasPendingAuthoredSuggestions(resolvedDoc) || hasLedgerPending;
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
  /** Where the text of the editor is in the document that suggestions change. */
  let suggested: Readonly<{ fromBase: (target: Span) => Mapping }> | undefined;
  if (proj) {
    if (typeof options?.projectDocument === 'function') {
      effectiveSource = options.projectDocument(resolvedDoc, proj);
    } else if (liveLedger && hasLedgerPending && !overrideDoc) {
      const { doc, fromBase } = liveLedger.project({
        kind: proj === 'proposed' ? 'proposed' : 'base',
      });
      effectiveSource = doc.toJSON();
      suggested = { fromBase };
    } else {
      effectiveSource = projectStaticInlineAuthoredDoc(resolvedDoc, proj);
    }
  }

  const withInk = (html: string): string => {
    if (!overlayInk) return html;
    const document = effectiveSource as DocumentValue;
    const { records } = resolvedDoc;
    // Ink belongs to the document, so a projection that only returns its text does not take it away.
    const kept = { ...(records && { records }), ...document };
    const projection = suggested
      ? { document, ...suggested }
      : proj && { document: kept };
    const isOwn = sourceEditor && !overrideDoc;
    const shown = isOwn
      ? sourceEditor
      : createStaticReadEditor(resolvedDoc, inkKit);
    try {
      const named = Object.keys(
        (projection?.document ?? resolvedDoc).roots ?? {}
      );
      const roots = new Set([
        root,
        ...named.filter((name) =>
          html.includes(
            `<div data-editor-content-root="${escapeHtmlAttr(name)}">`
          )
        ),
      ]);
      return overlayInk(shown, html, { projection, root, roots });
    } finally {
      if (!isOwn) shown.destroy();
    }
  };

  const pendingMediaMap =
    proj === 'proposed'
      ? collectStaticPendingMedia(
          sourceEditor,
          resolvedDoc,
          effectiveKit,
          liveLedger
        )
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
  if (Array.isArray(options?.presentation) && effectiveKit) {
    diagnostics.push(
      ...findMissingPresentation(effectiveKit, peers, resolvedDoc)
    );
  }

  const effComps = effectiveKit
    ? staticComponents(effectiveKit.plugins)
    : undefined;
  const effDecor = effectiveKit?.plugins.getFacet(decorationFacet);
  const effRenderStatic = effectiveKit?.plugins.getFacet(renderStaticFacet);
  const rich =
    effectiveKit?.plugins.keys.has('paragraphBorder') ||
    options?.presentation !== undefined ||
    options?.props !== undefined ||
    Boolean(effComps?.size) ||
    Boolean(effDecor?.length) ||
    [...(effectiveKit?.plugins.keys ?? [])].some(
      (k) =>
        effectiveKit &&
        Object.keys(staticRender(effectiveKit.plugins, k)).length > 0
    );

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
      root,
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
      return { data: withInk(data), diagnostics };
    } catch (error) {
      if (!isReactHookContextError(error)) throw error;
    } finally {
      if (pendingMediaMap) staticPendingMediaByEditor.delete(staticEditor);
      if (detached) staticSources.delete(detached);
      detached?.destroy?.();
    }
  }

  const serializedInner = serializeStaticHeadless(effectiveSource, {
    ...options,
    ...(sourceEditor ? { editor: sourceEditor } : {}),
    ...(effectiveKit ? { kit: effectiveKit } : {}),
    includeEditorAttrs:
      options?.includeEditorAttrs ?? Boolean(rich || options?.includeInk),
    resolveKey:
      (options?.resolveKey as SerializeStaticOptions['resolveKey']) ??
      createStaticNodeKeyResolver(),
    root,
  });
  return {
    data: withInk(
      `<div data-editor="true" data-editor-node="value">${serializedInner}</div>`
    ),
    diagnostics,
  };
}

/** Asynchronously renders a live editor into static HTML. */
export function renderStaticHtml(
  editor: Editor,
  options?: RenderStaticHtmlOptions
): Promise<StaticHtmlResult>;
/** Asynchronously renders a detached document or node list into static HTML. */
export function renderStaticHtml(
  document: DocumentValue | readonly Descendant[],
  options?: RenderStaticHtmlDocumentOptions
): Promise<StaticHtmlResult>;
export function renderStaticHtml(
  source: Editor | DocumentValue | readonly Descendant[],
  options?: RenderStaticHtmlOptions | RenderStaticHtmlDocumentOptions
): Promise<StaticHtmlResult> {
  try {
    return Promise.resolve(renderStaticHtmlSync(source, options));
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error))
    );
  }
}
