import {
  contributionFacet,
  decorationFacet,
  editOnlyFacet,
  facet,
  type Plugin,
  renderStaticFacet,
  slotFacet,
  valueGet,
} from '../core';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import { EditorSchemaValidationError } from '../core/schema';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
} from '../core/types';
import { sanitizeHtmlFragment } from '../html/static-html';
import {
  applyRecordSuggestionsToDoc,
  collectStaticPendingMedia,
  hasPendingAuthoredSuggestions,
  staticPendingMediaByEditor,
} from './authored';
import { EditorStatic } from './editor-static';
import { renderStaticNodeToHtml } from './html-nodes';
import {
  compilePresentationKit,
  compileStaticKit,
  createStaticElement,
  EMPTY_STATIC_KIT,
  isLiveEditor,
  isReactHookContextError,
  staticComponents,
  staticKitFromEditor,
  staticRender,
  validateStaticDocument,
} from './kit';
import {
  createStaticNodeKeyResolver,
  createStaticReadEditor,
  staticSources,
  withDocumentRead,
} from './read-editor';
import { serializeToHtml } from './serialize';
import type {
  RenderStaticHtmlDocumentOptions,
  RenderStaticHtmlOptions,
  StaticHtmlDiagnostic,
  StaticHtmlResult,
  StaticReactElement,
} from './types';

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
    for (const key of [
      'document',
      'editor',
      'fragment',
      'presentation',
      'inertRemoteMedia',
    ]) {
      if (options.props[key] !== undefined) {
        throw new TypeError(`Cannot pass "${key}" through props`);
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
      ? valueGet(effectiveSource)
      : (effectiveSource as DocumentValue);

  if (effectiveKit && !live) validateStaticDocument(effectiveKit, resolvedDoc);
  const hasPending = hasPendingAuthoredSuggestions(resolvedDoc);
  const proj: 'accepted' | 'proposed' | undefined =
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
        : applyRecordSuggestionsToDoc(resolvedDoc, proj);
  }

  const sourceEditor = live ? source : undefined;

  const pendingMediaMap =
    options?.projection === 'proposed'
      ? collectStaticPendingMedia(sourceEditor, resolvedDoc, effectiveKit)
      : null;

  const diagnostics: StaticHtmlDiagnostic[] = [];
  if (hasPending && proj) {
    diagnostics.push({
      code: 'authored-lossy-projection',
      severity: 'warning',
      impact: 'lossy',
      message: 'Export projects authored changes into plain content.',
    });
  }
  const peers = compilePresentationKit(options?.presentation);
  if (options?.presentation && effectiveKit) {
    const used = new Set<string>();
    const scan = (items: readonly Descendant[]) => {
      for (const node of items) {
        if (isElementNode(node)) {
          used.add(node.type);
          scan(node.children);
        } else {
          for (const key of Object.keys(node)) {
            if (key !== 'text') used.add(key);
          }
        }
      }
    };
    scan(resolvedDoc.children);
    for (const children of Object.values(resolvedDoc.roots ?? {})) {
      scan(children);
    }
    const effEditOnly = effectiveKit.plugins.getFacet(editOnlyFacet);
    const effComponents = staticComponents(effectiveKit.plugins);
    const effSlots = effectiveKit.plugins.getFacet(slotFacet);
    const peerComponents = peers ? staticComponents(peers.plugins) : undefined;
    const peerSlots = peers?.plugins.getFacet(slotFacet);
    for (const key of effectiveKit.plugins.pluginOrder) {
      const hasPeer = peers?.plugins.pluginKeys.has(key);
      const optsType = effectiveKit.plugins.pluginOptions.get(key)?.type;
      const nodeType = typeof optsType === 'string' ? optsType : key;
      const missingComponent =
        !editOnly(effEditOnly, key, 'component') &&
        (used.has(key) || used.has(nodeType)) &&
        (effComponents.has(key) || effComponents.has(nodeType)) &&
        !peerComponents?.has(key) &&
        !peerComponents?.has(nodeType);
      const missingSlot =
        !editOnly(effEditOnly, key, 'slots') &&
        ['afterNodeChildren', 'wrapNodeChildren'].some(
          (name) =>
            effSlots.get(name)?.some((slot) => slot.pluginKey === key) &&
            !(
              hasPeer &&
              peerSlots
                ?.get(name)
                ?.some(
                  (slot) =>
                    slot.pluginKey === key &&
                    typeof slot.component === 'function'
                )
            )
        );
      if (missingComponent || missingSlot) {
        diagnostics.push({
          code: 'missing-static-presentation',
          plugin: key,
          severity: 'warning',
          message: `Missing static presentation for ${key}`,
        });
      }
    }
  }
  const effSlots = effectiveKit?.plugins.getFacet(slotFacet);
  const effComponents = effectiveKit
    ? staticComponents(effectiveKit.plugins)
    : undefined;
  const effDecorations = effectiveKit?.plugins.getFacet(decorationFacet);
  const effRenderStatic = effectiveKit?.plugins.getFacet(renderStaticFacet);
  const rich =
    effectiveKit?.plugins.pluginKeys.has('paragraphBorder') ||
    options?.presentation !== undefined ||
    options?.props !== undefined ||
    Boolean(effComponents?.size) ||
    Boolean(effDecorations?.length) ||
    effectiveKit?.plugins.pluginOrder.some(
      (key) => Object.keys(staticRender(effectiveKit.plugins, key)).length > 0
    ) ||
    effSlots?.has('wrapNodeChildren') ||
    effSlots?.has('afterNodeChildren');
  const renderMarkup = options?.renderToStaticMarkup;
  const renderWithHooks =
    renderMarkup &&
    ((element: StaticReactElement) => ({
      data: sanitizeHtmlFragment(
        withDocumentRead(overrideDoc ? sourceEditor : undefined, () =>
          renderMarkup(element)
        ),
        { inertRemoteMedia: options?.inertRemoteMedia }
      ),
      diagnostics,
    }));
  const peerComponents = peers ? staticComponents(peers.plugins) : undefined;
  const component =
    options?.component ??
    (rich &&
    !options?.renderWidgetStatic &&
    (!effRenderStatic?.size ||
      (peerComponents &&
        [...effRenderStatic.keys()].every((type) => peerComponents.has(type))))
      ? EditorStatic
      : undefined);
  if (
    typeof component === 'function' ||
    (component && typeof component === 'object')
  ) {
    const canReuseSourceEditor =
      Boolean(sourceEditor) && effectiveSource === source;
    let detachedEditor: Editor | undefined;
    let staticEditor: Editor;
    if (canReuseSourceEditor && sourceEditor) {
      staticEditor = sourceEditor;
    } else {
      const initialValue = Array.isArray(effectiveSource)
        ? effectiveSource
        : '~state' in effectiveSource
          ? valueGet(effectiveSource)
          : (effectiveSource as DocumentValue);
      const docValue: DocumentValue = Array.isArray(initialValue)
        ? { children: initialValue }
        : initialValue;
      const staticKit =
        effectiveKit ??
        (options?.schema
          ? compileStaticKit([], options.schema)
          : EMPTY_STATIC_KIT);
      detachedEditor = createStaticReadEditor(docValue, staticKit);
      staticEditor = detachedEditor;
      if (sourceEditor && overrideDoc) {
        staticSources.set(staticEditor, sourceEditor);
      }
    }
    if (pendingMediaMap) {
      staticPendingMediaByEditor.set(staticEditor, pendingMediaMap);
    }
    const extraProps =
      options?.props && typeof options.props === 'object'
        ? (options.props as Record<string, unknown>)
        : {};
    const rootElement = createStaticElement(component as (props: any) => any, {
      ...extraProps,
      root: options?.root,
      includeEditorAttrs: options?.includeEditorAttrs ?? false,
      inertRemoteMedia: options?.inertRemoteMedia,
      externalTextFallback: options?.externalTextFallback,
      ...(options?.presentation !== undefined
        ? { presentation: options.presentation }
        : {}),
      ...(effectiveKit && !detachedEditor && !canReuseSourceEditor
        ? { kit: effectiveKit }
        : {}),
      editor: staticEditor,
    });
    try {
      const data = withDocumentRead(
        overrideDoc ? sourceEditor : undefined,
        () => renderStaticNodeToHtml(rootElement)
      );
      return { data, diagnostics };
    } catch (error) {
      if (!isReactHookContextError(error)) throw error;
      if (renderWithHooks) return renderWithHooks(rootElement);
    } finally {
      if (pendingMediaMap) staticPendingMediaByEditor.delete(staticEditor);
      if (detachedEditor) staticSources.delete(detachedEditor);
      detachedEditor?.destroy?.();
    }
  }

  let hitReactHookError = false;
  const serialization = {
    ...options,
    ...(sourceEditor ? { editor: sourceEditor } : {}),
    ...(effectiveKit ? { kit: effectiveKit } : {}),
    includeEditorAttrs:
      options?.includeEditorAttrs ?? Boolean(rich || options?.includeInk),
    resolveKey: options?.resolveKey ?? createStaticNodeKeyResolver(),
    _onReactHookError: () => {
      hitReactHookError = true;
    },
  };
  const serializedInner = serializeToHtml(effectiveSource, serialization);
  if (hitReactHookError && renderWithHooks) {
    const rootElement = createStaticElement(EditorStatic, {
      ...(options?.externalTextFallback
        ? { externalTextFallback: options.externalTextFallback }
        : {}),
      includeEditorAttrs: options?.includeEditorAttrs ?? false,
      ...(options?.inertRemoteMedia !== undefined
        ? { inertRemoteMedia: options.inertRemoteMedia }
        : {}),
      ...(effectiveKit ? { kit: effectiveKit } : {}),
      ...(options?.presentation !== undefined
        ? { presentation: options.presentation }
        : {}),
      ...(options?.root !== undefined ? { root: options.root } : {}),
      ...(sourceEditor && effectiveSource === source
        ? { editor: sourceEditor }
        : { value: effectiveSource }),
    });
    return renderWithHooks(rootElement);
  }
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
    if (typeof overlayStaticHtml !== 'function') return rendered;
    return rendered.then((result) => ({
      ...result,
      data: overlayStaticHtml(source, result.data),
    }));
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error))
    );
  }
}
