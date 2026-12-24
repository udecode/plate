import { nodeGet } from '../core';
import { pathCompare } from '../core/clone';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import { type CompiledKit, getPluginExtendFns } from '../core/plugins';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  type Path,
  type TextNode,
} from '../core/types';
import {
  type defaultElementSpec,
  type HtmlRenderSpec,
  sanitizeTag,
  VOID_TAGS,
} from '../html/core-html';
import {
  createStaticDecorateNode,
  createStaticDecorateTextLeaf,
} from './decorate';
import {
  collectPresentationComponents,
  createStaticElement,
  EMPTY_STATIC_KIT,
  toStaticReactProps,
} from './kit';
import { renderStaticTextLeafElement } from './leaf';
import {
  createStaticReadEditor,
  type memoFor,
  staticSources,
  withDocumentRead,
} from './read-editor';
import type {
  EditorStaticProps,
  StaticInterval,
  StaticReactNode,
} from './types';

type StaticSlotEntry = {
  readonly component: unknown;
  readonly pluginKey: string;
};

type StaticElementSpec = ReturnType<typeof defaultElementSpec>;

export interface EditorStaticRenderContext {
  readonly afterSlots: readonly StaticSlotEntry[];
  readonly componentRenderers: ReadonlyMap<
    string,
    (props: Record<string, unknown>) => unknown
  >;
  readonly decorators: Map<
    string,
    ReturnType<typeof createStaticDecorateTextLeaf>
  >;
  readonly nodeDecorators: Map<
    string,
    ReturnType<typeof createStaticDecorateNode>
  >;
  readonly dependencies: readonly unknown[];
  readonly docForRead: DocumentValue;
  readonly documentKey: Editor;
  readonly drawingKit: CompiledKit | undefined;
  readonly editor: Editor | undefined;
  readonly effectiveKit: CompiledKit | undefined;
  readonly externalTextFallback: EditorStaticProps['externalTextFallback'];
  readonly includeEditorAttrs: boolean | undefined;
  readonly includeStringSpan: boolean | undefined;
  readonly inert: boolean;
  readonly intervals: Map<string, StaticInterval[]>;
  readonly kitWithoutWrapSlots: CompiledKit | undefined;
  readonly memo: ReturnType<typeof memoFor> | undefined;
  readonly noteTargets: ReadonlySet<string>;
  readonly presentation: unknown;
  readonly presentationKit: CompiledKit | undefined;
  readonly readEditor: Editor;
  readonly rootEditorSource: Editor;
  readonly rootName: string;
  readonly scopedEditorsByRoot: Map<string, Editor>;
  readonly wrapChildrenSlots: readonly StaticSlotEntry[] | undefined;
}

export function getReadEditorForRoot(
  ctx: EditorStaticRenderContext,
  targetRoot: string
): Editor {
  const cached = ctx.scopedEditorsByRoot.get(targetRoot);
  if (cached) return cached;
  const resolved =
    targetRoot === ctx.rootName
      ? ctx.rootEditorSource
      : createStaticReadEditor(
          {
            ...ctx.docForRead,
            children:
              ctx.docForRead.roots &&
              Object.hasOwn(ctx.docForRead.roots, targetRoot)
                ? ctx.docForRead.roots[targetRoot]
                : [],
          },
          ctx.effectiveKit,
          targetRoot
        );
  ctx.scopedEditorsByRoot.set(targetRoot, resolved);
  return resolved;
}

export function getNodeDecoratorForRoot(
  ctx: EditorStaticRenderContext,
  name: string,
  reader: Editor
) {
  if (!ctx.nodeDecorators.has(name)) {
    ctx.nodeDecorators.set(
      name,
      createStaticDecorateNode(reader, ctx.effectiveKit, ctx.presentationKit)
    );
  }
  return ctx.nodeDecorators.get(name);
}

export function getDecoratorForRoot(
  ctx: EditorStaticRenderContext,
  name: string,
  reader: Editor
) {
  if (!ctx.decorators.has(name)) {
    const items: StaticInterval[] = [];
    ctx.intervals.set(name, items);
    ctx.decorators.set(
      name,
      createStaticDecorateTextLeaf(
        reader,
        ctx.effectiveKit,
        ctx.presentation === undefined
          ? undefined
          : (ctx.presentationKit ?? EMPTY_STATIC_KIT),
        items
      )
    );
  }
  return ctx.decorators.get(name);
}

export function reuseMemoizedNode(
  memo: ReturnType<typeof memoFor> | undefined,
  node: Descendant,
  deps: readonly unknown[],
  draw: () => StaticReactNode
): StaticReactNode {
  if (!memo) return draw();
  const last = memo.get(node);
  if (
    last &&
    last.deps.length === deps.length &&
    deps.every((v, i) => Object.is(last.deps[i], v))
  ) {
    return last.result;
  }
  const result = draw();
  memo.set(node, { deps, result });
  return result;
}

export function collectNoteTargets(
  activeKit: CompiledKit | undefined,
  nodes: readonly Descendant[],
  docForRead: DocumentValue,
  rootName: string
): Set<string> {
  const noteTargets = new Set<string>();
  if (
    !activeKit?.pluginsByKey.has('footnote') &&
    !activeKit?.pluginsByKey.has('footnoteReference')
  ) {
    return noteTargets;
  }
  const collect = (items: readonly Descendant[], name = rootName) => {
    for (const node of items) {
      if (!isElementNode(node)) continue;
      if (typeof node.ref === 'string') {
        noteTargets.add(`${name}:${node.type}:${node.ref}`);
      }
      collect(node.children, name);
    }
  };
  collect(nodes);
  for (const [name, rootNodes] of Object.entries(docForRead.roots ?? {})) {
    collect(rootNodes, name);
  }
  return noteTargets;
}

export function resolveEditorStaticSlotsAndComponents(
  activeKit: CompiledKit | undefined,
  presentationKit: CompiledKit | undefined,
  drawingKit: CompiledKit | undefined,
  presentation: unknown,
  editor: Editor | undefined
) {
  const slotsFor = (name: string) =>
    drawingKit?.slots.get(name)?.filter((slot) => {
      const entry = drawingKit.pluginsByKey.get(slot.pluginKey);
      return (
        entry &&
        !editOnly(entry, 'slots') &&
        (presentation === undefined || typeof slot.component === 'function')
      );
    });
  const wrapChildrenSlots = slotsFor('wrapNodeChildren');
  const afterSlots: StaticSlotEntry[] = [
    ...(slotsFor('afterNodeChildren') ?? []),
  ];
  for (const entry of drawingKit?.pluginsOrdered ?? []) {
    if (
      editOnly(entry, 'slots') ||
      !getPluginExtendFns(entry.handle).length ||
      afterSlots.some((slot) => slot.pluginKey === entry.key)
    ) {
      continue;
    }
    if (presentation === undefined && editor) {
      const owner = staticSources.get(editor) ?? editor;
      const component = owner.plugin(entry.handle).slots?.afterNodeChildren;
      if (component) afterSlots.push({ component, pluginKey: entry.key });
      continue;
    }
    if (
      !activeKit?.slots
        .get('afterNodeChildren')
        ?.some((slot) => slot.pluginKey === entry.key)
    ) {
      continue;
    }
    for (const extend of getPluginExtendFns(entry.handle)) {
      const extension = extend(
        new Proxy(
          {},
          {
            get() {
              throw new Error('Plate runtime is not installed.');
            },
          }
        )
      );
      const component = extension?.slots?.afterNodeChildren;
      if (component) afterSlots.push({ component, pluginKey: entry.key });
    }
  }

  const componentRenderers = new Map<
    string,
    (props: Record<string, unknown>) => unknown
  >();
  if (presentation !== undefined) {
    if (presentationKit?.components && presentationKit.components.size > 0) {
      for (const [elType, comp] of presentationKit.components.entries()) {
        if (typeof comp === 'function') {
          componentRenderers.set(
            elType,
            comp as (props: Record<string, unknown>) => unknown
          );
        }
      }
    }
    for (const [elType, comp] of collectPresentationComponents(
      presentation
    ).entries()) {
      componentRenderers.set(elType, comp);
    }
  } else if (activeKit?.components && activeKit.components.size > 0) {
    for (const [elType, comp] of activeKit.components.entries()) {
      if (typeof comp === 'function') {
        componentRenderers.set(
          elType,
          comp as (props: Record<string, unknown>) => unknown
        );
      }
    }
  }

  for (const entry of drawingKit?.pluginsOrdered ?? []) {
    if (editOnly(entry, 'component')) {
      for (const [key, comp] of componentRenderers) {
        if (comp === drawingKit?.components.get(entry.key)) {
          componentRenderers.delete(key);
        }
      }
    }
  }

  return { afterSlots, componentRenderers, wrapChildrenSlots };
}

export function wrapElementChildren(
  ctx: EditorStaticRenderContext,
  el: ElementNode,
  path: Path,
  activeReadEditor: Editor,
  elementAttrs: Record<string, unknown>,
  spec: StaticElementSpec,
  baseChildren: StaticReactNode
): StaticReactNode {
  let wrapped: StaticReactNode = baseChildren;
  if (ctx.wrapChildrenSlots && ctx.wrapChildrenSlots.length > 0) {
    for (const slotEntry of ctx.wrapChildrenSlots) {
      const wrapperFn = slotEntry.component as
        | (((p: Record<string, unknown>) => unknown) & {
            readonly domSpec?: (ctx: {
              readonly editor: unknown;
              readonly element: ElementNode;
              readonly path: Path;
            }) => unknown;
          })
        | undefined;
      if (typeof wrapperFn !== 'function') continue;
      let handled = false;
      try {
        const wrapperProps = {
          attributes: elementAttrs,
          children: wrapped,
          editor: activeReadEditor,
          element: el,
          path,
        };
        const innerFn = wrapperFn(wrapperProps);
        if (typeof innerFn === 'function') {
          const rendered = (innerFn as (p: Record<string, unknown>) => unknown)(
            wrapperProps
          );
          if (rendered !== undefined && rendered !== null) {
            wrapped = rendered as StaticReactNode;
            handled = true;
          }
        }
      } catch {
        // Fall back to static domSpec below if React hooks threw
      }
      if (!handled && typeof wrapperFn.domSpec === 'function') {
        try {
          const domWrappers = wrapperFn.domSpec({
            editor: activeReadEditor,
            element: el,
            path,
          });
          if (Array.isArray(domWrappers) && domWrappers.length > 0) {
            for (let i = domWrappers.length - 1; i >= 0; i -= 1) {
              const w = domWrappers[i] as {
                readonly attrs?: Readonly<Record<string, string | undefined>>;
                readonly className?: string;
                readonly style?: Readonly<
                  Record<string, string | number | undefined>
                >;
                readonly tag?: string;
              };
              if (!w || typeof w.tag !== 'string') continue;
              const wTag = sanitizeTag(w.tag, 'div');
              if (VOID_TAGS.has(wTag)) continue;
              wrapped = createStaticElement(
                wTag,
                toStaticReactProps(w.attrs, w.className, w.style),
                wrapped
              );
            }
          }
        } catch {
          // Ignore
        }
      }
    }
  }
  if (Array.isArray(spec.wrappers) && spec.wrappers.length > 0) {
    for (let i = spec.wrappers.length - 1; i >= 0; i -= 1) {
      const w = spec.wrappers[i];
      const wTag = sanitizeTag(w.tag, 'div');
      if (VOID_TAGS.has(wTag)) continue;
      wrapped = createStaticElement(
        wTag,
        toStaticReactProps(w.attrs, w.className, w.style),
        wrapped
      );
    }
  }
  return wrapped;
}

export function renderStaticTextNode(
  ctx: EditorStaticRenderContext,
  node: TextNode,
  path: Path,
  key: string,
  currentRoot: string,
  activeReadEditor: Editor,
  decorate: HtmlRenderSpec['decorateTextLeaf'] | undefined,
  spans: ReturnType<NonNullable<HtmlRenderSpec['decorateTextLeaf']>> | undefined
): StaticReactNode {
  const inline = ctx.intervals
    .get(currentRoot)
    ?.filter(
      ({ item, start, end }) =>
        !item.block &&
        pathCompare(start.path, path) <= 0 &&
        pathCompare(path, end.path) <= 0
    );
  const parent =
    !node.text.endsWith('\n') || path.length === 1
      ? undefined
      : nodeGet(activeReadEditor, path.slice(0, -1));
  const extraBreak =
    node.text.endsWith('\n') &&
    (decorate || ctx.includeEditorAttrs !== false) &&
    parent &&
    isElementNode(parent) &&
    path.at(-1) === parent.children.length - 1;
  return reuseMemoizedNode(
    ctx.memo,
    node,
    [
      ...ctx.dependencies,
      key,
      currentRoot,
      extraBreak,
      inline?.length ? inline : null,
      spans?.length ? JSON.stringify(spans) : null,
      node.authored ? ctx.documentKey : undefined,
    ],
    () => {
      const rendered = withDocumentRead(
        ctx.rootEditorSource === ctx.editor ? undefined : ctx.editor,
        () =>
          renderStaticTextLeafElement(
            node,
            path,
            currentRoot,
            key,
            spans ? () => spans : undefined,
            ctx.componentRenderers,
            ctx.drawingKit,
            activeReadEditor,
            ctx.includeStringSpan,
            true,
            inline
          )
      );
      if (!extraBreak) return rendered;
      return [
        rendered,
        createStaticElement(
          'span',
          { 'data-editor-prevent-deserialization': true },
          '\n',
          `${key}.break`
        ),
      ];
    }
  );
}
