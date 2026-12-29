import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import { facet, type Plugin } from '../core/facet';
import {
  contributionFacet,
  decorationFacet,
  editOnlyFacet,
  renderStaticFacet,
  slotFacet,
} from '../core/facets';
import { EditorSchemaValidationError } from '../core/schema';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  type NodeKey,
} from '../core/types';
import { type HtmlRenderSpec, renderNodeToHtml } from '../html/core-html';
import { sanitizeHtmlFragment } from '../html/static-html';
import {
  collectStaticPendingMedia,
  hasPendingAuthoredSuggestions,
  projectStaticInlineAuthoredDoc,
  staticPendingMediaByEditor,
} from './authored';
import {
  createStaticDecorateNode,
  createStaticDecorateTextLeaf,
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
  emptyStaticCompilation,
  isLiveEditor,
  isReactHookContextError,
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
  StaticReactElement,
} from './types';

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
    const nodeOptions = {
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
    };
    return nodes
      .map((node, i) => renderNodeToHtml(node, [i], nodeOptions, false, false))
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
    rootEditorSource,
    rootName: options.root ?? 'main',
  });
  return renderStaticElementToHtml(tree, { inertRemoteMedia });
}

/** Refuses calls whose options contradict each other. */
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
  const editOnlyParts = plugins.getFacet(editOnlyFacet);
  const components = staticComponents(plugins);
  const slots = plugins.getFacet(slotFacet);
  const peerComponents = peers ? staticComponents(peers.plugins) : undefined;
  const peerSlots = peers?.plugins.getFacet(slotFacet);

  return [...plugins.pluginOrder]
    .filter((key) => {
      const given = plugins.pluginOptions.get(key)?.type;
      const names = [key, typeof given === 'string' ? given : key];
      const lacksComponent =
        !editOnly(editOnlyParts, key, 'component') &&
        names.some((name) => used.has(name)) &&
        names.some((name) => components.has(name)) &&
        !names.some((name) => peerComponents?.has(name));
      const lacksSlot =
        !editOnly(editOnlyParts, key, 'slots') &&
        ['afterNodeChildren', 'wrapNodeChildren'].some(
          (name) =>
            slots.get(name)?.some(({ pluginKey }) => pluginKey === key) &&
            !(
              peers?.plugins.pluginKeys.has(key) &&
              peerSlots
                ?.get(name)
                ?.some(
                  ({ component, pluginKey }) =>
                    pluginKey === key && typeof component === 'function'
                )
            )
        );

      return lacksComponent || lacksSlot;
    })
    .map((key) => ({
      code: 'missing-static-presentation',
      message: `Missing static presentation for ${key}`,
      plugin: key,
      severity: 'warning',
    }));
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
    diagnostics.push(
      ...findMissingPresentation(effectiveKit, peers, resolvedDoc)
    );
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
