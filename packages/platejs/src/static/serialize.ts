import { isSafeObjectKey } from '../core/clone';
import type { Editor } from '../core/editor-types';
import type { CompiledKit } from '../core/plugins';
import { sanitizeHtmlFragment } from '../core/static-html';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isTextNode,
  type NodeKey,
  type Path,
} from '../core/types';
import {
  applyKitInjectsToSpec,
  defaultElementSpec,
  escapeHtmlAttr,
  type HtmlRenderSpec,
  INLINE_CONTENT_TAGS,
  renderNodeToHtml,
  sanitizeTag,
  serializeAttrs,
  VOID_TAGS,
} from '../html/core-html';
import { createStaticDecorateTextLeaf } from './decorate';
import { renderStaticReactNodeToHtml } from './html-nodes';
import {
  collectPresentationComponents,
  createStaticElement,
  escapeHtmlText,
  isReactHookContextError,
  STATIC_RAW_CHILDREN_MARKER,
  stripEditOnlyInjects,
} from './kit';
import {
  collectStaticMarkRenderConfigs,
  renderStaticTextLeafElement,
} from './leaf';
import { createStaticReadEditor, scopeStaticEditorToRoot } from './read-editor';
import type { SerializeStaticOptions } from './types';

/**
 * 100% DOM-free and React-free static HTML serializer sharing the single
 * sanitized HTML renderer in Layer 0 (`html/core-html.ts`).
 */
export function serializeToHtml(
  source: Editor | DocumentValue | readonly Descendant[],
  options: SerializeStaticOptions = {}
): string {
  let nodes: readonly Descendant[];
  let { kit, readOnly, resolveKey } = options;
  let editorRef: Editor | undefined = options.editor;
  if (Array.isArray(source)) {
    nodes = source;
    if (!editorRef) {
      editorRef = createStaticReadEditor({ children: source }, kit);
    }
  } else if ('read' in source && 'kit' in source) {
    const ed = source;
    editorRef = ed;
    nodes = ed.read.children(options.root);
    kit ??= ed.kit;
    readOnly ??= ed.read.readOnly();
    if (options.includeEditorAttrs && !resolveKey) {
      resolveKey = (n) =>
        ed.read.key(n, options.root) ?? (0 as unknown as NodeKey);
    }
  } else {
    const doc = source as DocumentValue;
    const normRoot =
      options.root === undefined || options.root === 'main'
        ? undefined
        : options.root;
    if (!editorRef) {
      editorRef = createStaticReadEditor(doc, kit);
    }
    nodes =
      normRoot !== undefined
        ? normRoot.length > 0 &&
          isSafeObjectKey(normRoot) &&
          doc.roots &&
          Object.hasOwn(doc.roots, normRoot)
          ? doc.roots[normRoot]
          : []
        : doc.children;
  }

  editorRef = scopeStaticEditorToRoot(editorRef, options.root);

  const componentRenderers = new Map<
    string,
    (props: Record<string, unknown>) => unknown
  >();
  if (options.presentation !== undefined) {
    const presentationComponents = collectPresentationComponents(
      options.presentation
    );
    for (const [elType, comp] of presentationComponents.entries()) {
      componentRenderers.set(elType, comp);
    }
  } else if (kit?.components && kit.components.size > 0) {
    for (const [elType, comp] of kit.components.entries()) {
      if (typeof comp === 'function') {
        componentRenderers.set(
          elType,
          comp as (props: Record<string, unknown>) => unknown
        );
      }
    }
  }
  const wrapChildrenSlots = kit?.slots.get('wrapNodeChildren');
  const hasWrapSlots = Boolean(
    wrapChildrenSlots && wrapChildrenSlots.length > 0
  );
  const inertRemoteMedia = options.inertRemoteMedia === true;
  const sanitizeCustomHtml = inertRemoteMedia
    ? (raw: string) => sanitizeHtmlFragment(raw, { inertRemoteMedia: true })
    : sanitizeHtmlFragment;
  const staticDecorateTextLeaf = createStaticDecorateTextLeaf(editorRef, kit);
  const staticDomSpec: HtmlRenderSpec | undefined = staticDecorateTextLeaf
    ? { decorateTextLeaf: staticDecorateTextLeaf }
    : undefined;

  const staticKit = stripEditOnlyInjects(kit);
  const markRenderConfigs = collectStaticMarkRenderConfigs(staticKit);
  if (
    componentRenderers.size === 0 &&
    !hasWrapSlots &&
    markRenderConfigs.size === 0
  ) {
    let html = '';
    for (let i = 0; i < nodes.length; i += 1) {
      html += renderNodeToHtml(
        nodes[i],
        [i],
        {
          ...(staticDomSpec ? { domSpec: staticDomSpec } : {}),
          editor: editorRef,
          externalTextFallback: options.externalTextFallback,
          includeEditorAttrs: options.includeEditorAttrs === true,
          inertRemoteMedia,
          kit: staticKit,
          readOnly,
          renderWidgetStatic: options.renderWidgetStatic,
          resolveKey,
          sanitizeCustomHtml,
          widgetTypes: options.widgetTypes,
        },
        false,
        false
      );
    }
    return html;
  }

  const kitWithoutWrapSlots: CompiledKit | undefined = staticKit
    ? (() => {
        if (!staticKit.slots.has('wrapNodeChildren')) return staticKit;
        const filteredSlots = new Map(staticKit.slots);
        filteredSlots.delete('wrapNodeChildren');
        return { ...staticKit, slots: filteredSlots };
      })()
    : undefined;

  const applyWrapNodeChildren = (
    el: ElementNode,
    path: Path,
    childrenHtml: string
  ): string => {
    if (!wrapChildrenSlots || wrapChildrenSlots.length === 0 || !editorRef) {
      return childrenHtml;
    }
    let wrapped = childrenHtml;
    for (const slotEntry of wrapChildrenSlots) {
      const wrapperFn = slotEntry.component;
      if (typeof wrapperFn !== 'function') continue;
      try {
        const wrapperProps = {
          attributes: {},
          children: STATIC_RAW_CHILDREN_MARKER,
          editor: editorRef,
          element: el,
          path,
        };
        const innerFn = (wrapperFn as (p: Record<string, unknown>) => unknown)(
          wrapperProps
        );
        if (typeof innerFn === 'function') {
          const rendered = (innerFn as (p: Record<string, unknown>) => unknown)(
            wrapperProps
          );
          const htmlOut = renderStaticReactNodeToHtml(rendered);
          if (htmlOut.length > 0) {
            wrapped = htmlOut.replace(
              STATIC_RAW_CHILDREN_MARKER,
              () => wrapped
            );
          }
        }
      } catch (error) {
        if (!isReactHookContextError(error)) throw error;
        // Ignore wrappers that depend on live React hooks
      }
    }
    return wrapped;
  };

  const renderStaticNode = (
    node: Descendant,
    path: Path,
    insideInline: boolean,
    _isSoleChild: boolean,
    _forceLeafSpan: boolean
  ): string => {
    if (isTextNode(node)) {
      const leafEl = renderStaticTextLeafElement(
        node,
        path,
        options.root ?? 'main',
        path.join('.'),
        staticDecorateTextLeaf,
        componentRenderers,
        kit,
        editorRef,
        false,
        options.includeEditorAttrs === true
      );
      return renderStaticReactNodeToHtml(leafEl);
    }
    const el = node;
    const externalFallback = options.externalTextFallback?.(el);
    if (externalFallback !== undefined) {
      return `<pre data-external-text="true">${escapeHtmlText(externalFallback)}</pre>`;
    }

    const schema = kit?.schema;
    const kitElementFn = kit?.domElementSpecs.get(el.type);
    const baseSpec = kitElementFn
      ? kitElementFn(el, path)
      : defaultElementSpec(el, {
          includeEditorAttrs: options.includeEditorAttrs === true,
          insideInline,
          schema,
        });
    const spec =
      kitWithoutWrapSlots && kitWithoutWrapSlots.injects.length > 0
        ? applyKitInjectsToSpec(
            baseSpec,
            el,
            path,
            kitWithoutWrapSlots,
            editorRef
          )
        : baseSpec;

    const fallbackTag =
      insideInline || schema?.isInline(el.type) ? 'span' : 'div';
    const tag = sanitizeTag(spec.tag, fallbackTag);
    const childInsideInline = insideInline || INLINE_CONTENT_TAGS.has(tag);

    let rawChildrenHtml = '';
    const kids = el.children;
    const soleChild = kids.length === 1;
    for (let i = 0; i < kids.length; i += 1) {
      rawChildrenHtml += renderStaticNode(
        kids[i],
        [...path, i],
        childInsideInline,
        soleChild,
        i > 0 && isTextNode(kids[i - 1])
      );
    }
    const childrenHtml = applyWrapNodeChildren(el, path, rawChildrenHtml);

    const comp = componentRenderers.get(el.type);
    if (comp) {
      try {
        const renderStaticChildRange = (range?: {
          readonly from?: number;
          readonly to?: number;
        }) => {
          if (!range || (range.from === undefined && range.to === undefined)) {
            return STATIC_RAW_CHILDREN_MARKER;
          }
          const elChildren = Array.isArray(el.children)
            ? (el.children as readonly Descendant[])
            : [];
          const from = Math.max(0, range.from ?? 0);
          const to = Math.min(
            elChildren.length - 1,
            range.to ?? elChildren.length - 1
          );
          if (to < from) return null;
          let sliceHtml = '';
          for (let i = from; i <= to; i += 1) {
            sliceHtml += renderStaticNode(
              elChildren[i],
              [...path, i],
              childInsideInline,
              from === to,
              i > from && isTextNode(elChildren[i - 1])
            );
          }
          return createStaticElement('div', {
            dangerouslySetInnerHTML: { __html: sliceHtml },
            style: { display: 'contents' },
          });
        };
        const slots = {
          children: renderStaticChildRange,
          contentBoundary: (opts?: {
            readonly children?: unknown;
            readonly mounted?: boolean;
            readonly renderPlaceholder?: () => unknown;
            readonly scope?: {
              readonly from?: number;
              readonly to?: number;
              readonly type?: 'children' | 'self';
            };
          }) => {
            if (opts?.mounted === false) {
              return typeof opts.renderPlaceholder === 'function'
                ? opts.renderPlaceholder()
                : null;
            }
            if (opts?.children !== undefined) return opts.children;
            if (opts?.scope?.type === 'children') {
              return renderStaticChildRange({
                from: opts.scope.from,
                to: opts.scope.to,
              });
            }
            return STATIC_RAW_CHILDREN_MARKER;
          },
          contentRoot: (slotName: string) => {
            if (typeof slotName !== 'string' || slotName.length === 0) {
              return null;
            }
            const elRec = el as Record<string, unknown>;
            const childRoots =
              elRec.childRoots && typeof elRec.childRoots === 'object'
                ? (elRec.childRoots as Record<string, unknown>)
                : undefined;
            const contentRoots =
              elRec.contentRoots && typeof elRec.contentRoots === 'object'
                ? (elRec.contentRoots as Record<string, unknown>)
                : undefined;
            const rootKey =
              (childRoots &&
              Object.hasOwn(childRoots, slotName) &&
              typeof childRoots[slotName] === 'string'
                ? childRoots[slotName]
                : undefined) ??
              (contentRoots &&
              Object.hasOwn(contentRoots, slotName) &&
              typeof contentRoots[slotName] === 'string'
                ? contentRoots[slotName]
                : undefined) ??
              slotName;
            if (!rootKey || rootKey === options.root) return null;
            const rootNodes =
              editorRef?.read?.children?.(rootKey) ??
              (
                editorRef?.read as
                  | { readonly root?: (r: string) => readonly Descendant[] }
                  | undefined
              )?.root?.(rootKey) ??
              [];
            if (!Array.isArray(rootNodes) || rootNodes.length === 0) {
              return null;
            }
            const childRootHtml = serializeToHtml(source, {
              ...options,
              editor: editorRef,
              kit,
              root: rootKey,
            });
            return createStaticElement('div', {
              dangerouslySetInnerHTML: { __html: childRootHtml },
              'data-editor-content-root': rootKey,
            });
          },
        };
        const injectedAttrs: Record<string, unknown> = {
          ...spec.attrs,
          ...(spec.className ? { className: spec.className } : {}),
          ...(spec.style ? { style: spec.style } : {}),
        };
        const rendered = comp({
          attributes: injectedAttrs,
          children: STATIC_RAW_CHILDREN_MARKER,
          editor: editorRef,
          element: el,
          path,
          slots,
        });
        const htmlOut = renderStaticReactNodeToHtml(rendered);
        if (htmlOut.length > 0) {
          return htmlOut.replace(
            STATIC_RAW_CHILDREN_MARKER,
            () => childrenHtml
          );
        }
      } catch (error) {
        if (!isReactHookContextError(error)) throw error;
        const onHookError = (
          options as { readonly _onReactHookError?: () => void }
        )._onReactHookError;
        onHookError?.();
        // Fall through to default static renderer if component relies on React hooks
      }
    }

    const customStatic = kit?.renderStaticByType.get(el.type);
    if (customStatic) {
      const rendered = customStatic.render(
        el,
        childrenHtml,
        customStatic.options
      );
      if (typeof rendered === 'string') {
        return sanitizeCustomHtml(rendered);
      }
    }

    let fallbackChildrenHtml = childrenHtml;
    const elRec = el as Record<string, unknown>;
    const rawChildRoots =
      (elRec.childRoots && typeof elRec.childRoots === 'object'
        ? (elRec.childRoots as Record<string, unknown>)
        : undefined) ??
      (elRec.contentRoots && typeof elRec.contentRoots === 'object'
        ? (elRec.contentRoots as Record<string, unknown>)
        : undefined);
    if (rawChildRoots) {
      for (const rootKey of Object.values(rawChildRoots)) {
        if (
          typeof rootKey !== 'string' ||
          rootKey.length === 0 ||
          rootKey === options.root
        ) {
          continue;
        }
        const rootNodes =
          editorRef?.read?.children?.(rootKey) ??
          (
            editorRef?.read as
              | { readonly root?: (r: string) => readonly Descendant[] }
              | undefined
          )?.root?.(rootKey) ??
          [];
        if (Array.isArray(rootNodes) && rootNodes.length > 0) {
          const childRootHtml = serializeToHtml(source, {
            ...options,
            editor: editorRef,
            kit,
            root: rootKey,
          });
          fallbackChildrenHtml += `<div data-editor-content-root="${escapeHtmlAttr(rootKey)}">${childRootHtml}</div>`;
        }
      }
    }

    const attrOpts = inertRemoteMedia
      ? ({ inertRemoteMedia: true } as const)
      : undefined;
    const attrs = serializeAttrs(
      spec.attrs,
      spec.className,
      spec.style,
      undefined,
      attrOpts
    );
    if (VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
    return `<${tag}${attrs}>${fallbackChildrenHtml}</${tag}>`;
  };

  let html = '';
  for (let i = 0; i < nodes.length; i += 1) {
    html += renderStaticNode(nodes[i], [i], false, false, false);
  }
  return html;
}
