import {
  type DOMElementSpec,
  type DOMLeafSpec,
  type DOMLeafTagSpec,
  type DOMSpecAttributeValue,
  type DOMWrapperSpec,
  type Element,
  getSnapshotVersion,
  type NodeKey,
  type Path,
  RangeApi,
  type Text,
  TextApi,
} from '../../facade';
import {
  getCompiledPlateModelBinding,
  getCompiledPlatePlugin,
  getCompiledPlatePluginByType,
  getPlateRuntime,
  getResolvedPluginTargetBinding,
} from '../../internal/plugin/compilePlateModel';
import {
  type AnyWrapNodeChildrenDOMSpecResolver,
  attachPluginClassToLeafTags,
  composeDOMElementSpec,
  extractPlainElementAttributes,
  getComponentDomSpec,
  getWrapNodeChildrenDomSpec,
  isDeeplyFrozenLeafSpec,
  isValidDOMLeafSpec,
  isValidNativeDOMTag,
} from '../../internal/plugin/domSpec.internal';
import {
  finalizeNodeAttributes,
  isMarkActive,
  mergeNodeAttributes,
} from '../../internal/plugin/mergeNodeAttributes.internal';
import { pluginInjectNodeProps } from '../../internal/plugin/pluginInjectNodeProps';
import { getPluginNodeClass } from '../../internal/plugin/pluginNodeClass.internal';
import type { EditOnlyConfig } from '../../lib';
import type { Editor } from '../editor/Editor';
import type { AnyResolvedPlugin } from '../plugin/PlatePlugin';
import { getResolvedRenderSlots } from './pluginRenderElement.internal';

const BASE_BLOCK_ELEMENT_ATTRS: Record<string, unknown> = Object.freeze({
  'data-editor-node': 'element',
});
const BASE_INLINE_ELEMENT_ATTRS: Record<string, unknown> = Object.freeze({
  'data-editor-inline': true,
  'data-editor-node': 'element',
});
const EMPTY_LEAF_SPEC: DOMLeafSpec = Object.freeze({ tags: Object.freeze([]) });

const hasOwnDefinedEntry = (record: Record<string, unknown>): boolean => {
  for (const key in record) {
    if (Object.hasOwn(record, key) && record[key] !== undefined) {
      return true;
    }
  }

  return false;
};
const INTRINSIC_TAG_SPECS = new Map<string, DOMElementSpec>();

const getFrozenIntrinsicTagSpec = (tag: string): DOMElementSpec => {
  let spec = INTRINSIC_TAG_SPECS.get(tag);

  if (!spec) {
    spec = Object.freeze({ tag });
    INTRINSIC_TAG_SPECS.set(tag, spec);
  }

  return spec;
};

type CompiledInjectElementEntry = Readonly<{
  alwaysRun: boolean;
  isEditOnly: boolean;
  nodeKey: string | undefined;
  plugin: AnyResolvedPlugin;
}>;

const isPluginEditOnly = (
  editOnly: EditOnlyConfig | boolean | undefined,
  feature: 'inject' | 'render' | 'slots'
): boolean =>
  editOnly === true ||
  (typeof editOnly === 'object' &&
    editOnly !== null &&
    Boolean(editOnly[feature]));

export type ElementSpecEntry =
  | Readonly<{
      fastKind: 'intrinsic';
      isVoidTag: boolean;
      plugin: AnyResolvedPlugin;
      tag: keyof HTMLElementTagNameMap | null;
    }>
  | Readonly<{
      fastKind: 'path';
      plugin: AnyResolvedPlugin;
    }>
  | Readonly<{
      fastKind: 'plugin';
      plugin: AnyResolvedPlugin;
      pluginContext: Record<string, unknown>;
    }>
  | null;

const EMPTY_INJECT_ENTRIES: readonly CompiledInjectElementEntry[] =
  Object.freeze([]);
const PRE_MATCHED_INJECT_OPTIONS = Object.freeze({ preMatched: true });

const matchesCompiledInjectForElement = (
  editor: Editor,
  plugin: AnyResolvedPlugin,
  element: Element
): boolean => {
  const { isBlock: _isBlock, isLeaf } = plugin.inject ?? {};

  if (isLeaf) return false;
  if (_isBlock && !editor.read.schema.isBlock(element)) return false;
  if (element.type && plugin.targetPlugins.length > 0) {
    const elementPlugin = getCompiledPlatePluginByType(editor, element.type);
    const targetBinding = getResolvedPluginTargetBinding(editor, plugin);

    if (!elementPlugin || !targetBinding.names.includes(elementPlugin.name)) {
      return false;
    }
  }

  return true;
};

export const createPlateElementDomSpecResolver = ({
  hasAfterNodeChildren,
  hasBelowNodeWrappers,
  hasInjected,
  hasNodeWrappers,
  modelEditor,
  resolveElementEntry,
}: Readonly<{
  hasAfterNodeChildren: boolean;
  hasBelowNodeWrappers: boolean;
  hasInjected: boolean;
  hasNodeWrappers: boolean;
  modelEditor: Editor;
  resolveElementEntry: (type: string) => ElementSpecEntry;
}>) => {
  const plateRuntime = getPlateRuntime(modelEditor);
  const compiledInjectElementPlugins: CompiledInjectElementEntry[] = hasInjected
    ? plateRuntime.pluginCache.inject.nodeProps.element
        .map(
          (name) =>
            getCompiledPlatePlugin(modelEditor, name) as unknown as
              | AnyResolvedPlugin
              | undefined
        )
        .filter((plugin): plugin is AnyResolvedPlugin => Boolean(plugin))
        .map((plugin) => {
          const injectNodeProps = plugin.inject.nodeProps;
          const nodeKey =
            (injectNodeProps?.nodeKey ??
              getCompiledPlateModelBinding(modelEditor, plugin)?.propertyKey) ||
            undefined;
          const alwaysRun =
            !nodeKey ||
            typeof injectNodeProps?.query === 'function' ||
            typeof injectNodeProps?.transformProps === 'function';

          return {
            alwaysRun,
            isEditOnly: isPluginEditOnly(plugin.editOnly, 'inject'),
            nodeKey,
            plugin,
          };
        })
    : [];
  const injectEntriesByType = new Map<
    string,
    readonly CompiledInjectElementEntry[]
  >();
  const getInjectEntriesForElement = (
    element: Element
  ): readonly CompiledInjectElementEntry[] => {
    if (compiledInjectElementPlugins.length === 0) return EMPTY_INJECT_ENTRIES;

    const { type } = element;
    let cached = injectEntriesByType.get(type);

    if (cached !== undefined) return cached;

    const matched: CompiledInjectElementEntry[] = [];

    for (const injectEntry of compiledInjectElementPlugins) {
      if (
        matchesCompiledInjectForElement(
          modelEditor,
          injectEntry.plugin,
          element
        )
      ) {
        matched.push(injectEntry);
      }
    }

    cached = matched.length > 0 ? matched : EMPTY_INJECT_ENTRIES;
    injectEntriesByType.set(type, cached);

    return cached;
  };
  const belowSlotEntries = hasBelowNodeWrappers
    ? getResolvedRenderSlots(modelEditor).wrapNodeChildren
    : [];
  let hasUnsupportedBelowSlot = false;
  const belowSlotResolvers: AnyWrapNodeChildrenDOMSpecResolver[] = [];

  for (const slot of belowSlotEntries) {
    if (isPluginEditOnly(slot.plugin.editOnly, 'slots')) {
      hasUnsupportedBelowSlot = true;
      break;
    }
    const wrapDomSpec = getWrapNodeChildrenDomSpec(slot.renderBelow);

    if (!wrapDomSpec) {
      hasUnsupportedBelowSlot = true;
      break;
    }
    belowSlotResolvers.push(wrapDomSpec);
  }

  const canAttempt = (): boolean => {
    if (hasNodeWrappers || hasAfterNodeChildren || hasUnsupportedBelowSlot) {
      return false;
    }

    const paraEntry = resolveElementEntry('paragraph');

    if (!paraEntry) return true;

    const { component } = paraEntry.plugin;

    return (
      component === undefined ||
      typeof component === 'string' ||
      Boolean(getComponentDomSpec(component))
    );
  };

  const resolveElement = (
    element: Element,
    context: Readonly<{
      editor?: unknown;
      isInline: boolean;
      isVoid: boolean;
      path?: Path;
    }>
  ): DOMElementSpec | null => {
    if (
      context.isVoid ||
      hasNodeWrappers ||
      hasAfterNodeChildren ||
      hasUnsupportedBelowSlot
    ) {
      return null;
    }
    if (
      'childRoots' in element &&
      element.childRoots !== undefined &&
      element.childRoots !== null
    ) {
      return null;
    }

    const activeEditor = (context.editor as Editor | undefined) ?? modelEditor;

    let extraAttributes: Record<string, unknown> | undefined;

    const injectEntries = getInjectEntriesForElement(element);

    if (injectEntries.length > 0) {
      const baseHostAttributes = context.isInline
        ? BASE_INLINE_ELEMENT_ATTRS
        : BASE_BLOCK_ELEMENT_ATTRS;

      for (const injectEntry of injectEntries) {
        if (
          !injectEntry.alwaysRun &&
          injectEntry.nodeKey !== undefined &&
          element[injectEntry.nodeKey] === undefined
        ) {
          continue;
        }
        const currentAttributes = extraAttributes
          ? { ...baseHostAttributes, ...extraAttributes }
          : baseHostAttributes;
        const injectedProps = pluginInjectNodeProps(
          activeEditor,
          injectEntry.plugin,
          {
            attributes: currentAttributes,
            element,
            path: context.path,
          },
          PRE_MATCHED_INJECT_OPTIONS
        );

        if (!injectedProps || !hasOwnDefinedEntry(injectedProps)) {
          continue;
        }
        if (injectEntry.isEditOnly) return null;

        extraAttributes = extraAttributes
          ? mergeNodeAttributes(
              extraAttributes,
              injectedProps as Record<string, unknown>
            )
          : { ...(injectedProps as Record<string, unknown>) };
      }
    }

    let extraWrappers: DOMWrapperSpec[] | undefined;

    if (belowSlotResolvers.length > 0) {
      // Match pipeRenderElement wrap order: slot 0 is innermost, slot N-1 is outermost.
      for (let i = belowSlotResolvers.length - 1; i >= 0; i -= 1) {
        const wrappers = belowSlotResolvers[i]({
          editor: activeEditor,
          element,
        });

        if (wrappers === null) return null;
        if (wrappers.length === 0) continue;

        for (const wrapper of wrappers) {
          if (!wrapper || !isValidNativeDOMTag(wrapper.tag)) return null;
        }
        extraWrappers ??= [];
        extraWrappers.push(...wrappers);
      }
    }

    const entry = resolveElementEntry(element.type);

    if (!entry) {
      return composeDOMElementSpec({
        extraAttributes,
        extraWrappers,
        isInline: context.isInline,
        spec: getFrozenIntrinsicTagSpec(context.isInline ? 'span' : 'div'),
      });
    }

    const { plugin } = entry;

    if (
      isPluginEditOnly(plugin.editOnly, 'render') ||
      plugin.rules.selection?.affinity === 'directional'
    ) {
      return null;
    }

    const pluginClass = getPluginNodeClass(plugin.name) || undefined;

    if (plugin.render.attributes) {
      const renderAttrsSource = plugin.render.attributes;
      const renderAttrs =
        typeof renderAttrsSource === 'function'
          ? renderAttrsSource({
              ...(entry.fastKind === 'plugin'
                ? (entry.pluginContext as any)
                : {}),
              editor: activeEditor,
              element,
            })
          : renderAttrsSource;

      if (
        renderAttrs &&
        typeof renderAttrs === 'object' &&
        hasOwnDefinedEntry(renderAttrs as Record<string, unknown>)
      ) {
        extraAttributes = extraAttributes
          ? mergeNodeAttributes(
              extraAttributes,
              renderAttrs as Record<string, unknown>
            )
          : { ...(renderAttrs as Record<string, unknown>) };
      }
    }

    if (
      extraAttributes &&
      !extractPlainElementAttributes(
        finalizeNodeAttributes({ ...extraAttributes })
      )
    ) {
      return null;
    }

    const { component } = plugin;
    const isComponentRenderer =
      component !== undefined && typeof component !== 'string';

    let rawSpec: DOMElementSpec | null;

    if (isComponentRenderer) {
      const componentDomSpec = getComponentDomSpec(component);

      if (!componentDomSpec) return null;

      rawSpec = componentDomSpec({
        editor: activeEditor,
        element,
        isInline: context.isInline,
        isVoid: false,
      }) as DOMElementSpec | null;
    } else if (typeof plugin.render.domSpec === 'function') {
      rawSpec = plugin.render.domSpec({
        editor: activeEditor,
        element,
        isInline: context.isInline,
        isVoid: false,
      }) as DOMElementSpec | null;
    } else {
      rawSpec = getFrozenIntrinsicTagSpec(
        typeof component === 'string'
          ? component
          : context.isInline
            ? 'span'
            : 'div'
      );
    }

    if (!rawSpec) return null;

    return composeDOMElementSpec({
      extraAttributes,
      extraWrappers,
      isInline: context.isInline,
      pluginClass,
      spec: rawSpec,
    });
  };

  return { canAttempt, resolveElement };
};

export type LeafSpecEntry = Readonly<{
  className?: string;
  component?: unknown;
  editOnly?: EditOnlyConfig | boolean;
  hasRenderAttributes: boolean;
  key: string;
  renderDomSpec?:
    | ((context: any) => DOMElementSpec | DOMLeafSpec | null)
    | null;
  selectionAffinity?: string;
  tag?: string;
}>;

export type LeafTextInjectionMatcher = Readonly<{
  hasAll: boolean;
  match: (marks: Readonly<Record<string, unknown>>) => boolean;
}>;

export const createLeafTextInjectionMatcher = (
  editor: Editor
): LeafTextInjectionMatcher => {
  const runtime = getPlateRuntime(editor);
  const reaches: string[] = [];

  for (const name of runtime.pluginCache.inject.nodeProps.text) {
    const plugin = getCompiledPlatePlugin(editor, name);
    const injectNodeProps = plugin?.inject.nodeProps;

    if (!plugin || !injectNodeProps) continue;

    const nodeKey =
      injectNodeProps.nodeKey ??
      getCompiledPlateModelBinding(editor, plugin)?.propertyKey;

    if (
      nodeKey === 'text' ||
      (!nodeKey &&
        (typeof injectNodeProps.query === 'function' ||
          typeof injectNodeProps.transformNodeValue === 'function' ||
          typeof injectNodeProps.transformProps === 'function'))
    ) {
      reaches.push('all');
      continue;
    }

    if (
      injectNodeProps.textScope !== 'nodeKey' &&
      (typeof injectNodeProps.transformNodeValue === 'function' ||
        typeof injectNodeProps.transformProps === 'function')
    ) {
      reaches.push('all');
      continue;
    }

    if (nodeKey) {
      reaches.push(nodeKey);
    }
  }

  if (reaches.length === 0) {
    return {
      hasAll: false,
      match: (): boolean => false,
    };
  }

  const hasAll = reaches.includes('all');

  return {
    hasAll,
    match: (marks: Readonly<Record<string, unknown>>): boolean =>
      hasAll ||
      reaches.some(
        (reach) =>
          Object.hasOwn(marks, reach) &&
          marks[reach] !== undefined &&
          marks[reach] !== null
      ),
  };
};

export const subscribeHardAffinityBoundaryChanges = (
  editor: Editor,
  hardAffinityLeafKeys: readonly string[],
  listener: (changedNodeKeys: readonly NodeKey[]) => void
): (() => void) => {
  type ActiveHardBoundary = Readonly<{
    ancestorKeys: readonly NodeKey[];
    leafKey: NodeKey;
  }>;

  const readActiveBoundary = (): ActiveHardBoundary | null =>
    editor.read((state) => {
      const selection = state.selection();

      if (!selection || !RangeApi.isCollapsed(selection)) return null;

      const { focus } = selection;
      const node = state.nodes.get(focus.path)?.[0];

      if (!node || !TextApi.isText(node)) return null;
      if (focus.offset !== 0 && focus.offset !== node.text.length) return null;

      let hasHardMark = false;

      for (const key of hardAffinityLeafKeys) {
        if (isMarkActive(node, key)) {
          hasHardMark = true;
          break;
        }
      }
      if (!hasHardMark) return null;

      const leafKey = state.key(node);

      if (!leafKey) return null;

      const ancestorKeys: NodeKey[] = [];

      for (let depth = 1; depth < focus.path.length; depth += 1) {
        const ancestorKey = state.key(focus.path.slice(0, depth));

        if (ancestorKey) ancestorKeys.push(ancestorKey);
      }

      return { ancestorKeys, leafKey };
    });

  let previous = readActiveBoundary();

  return editor.subscribeCommit(() => {
    const next = readActiveBoundary();

    if (previous?.leafKey === next?.leafKey) return;

    const changed: NodeKey[] = [];

    if (previous) {
      changed.push(...previous.ancestorKeys, previous.leafKey);
    }
    if (next) {
      changed.push(...next.ancestorKeys, next.leafKey);
    }
    previous = next;

    if (changed.length > 0) {
      listener(changed);
    }
  });
};

const readActiveHardAffinityBoundaryText = (editor: Editor): Text | null => {
  const selection = editor.read.selection();

  if (!selection || !RangeApi.isCollapsed(selection)) return null;

  const { focus } = selection;
  const selectedText = editor.read.nodes.get(focus.path)?.[0];

  if (!selectedText || !TextApi.isText(selectedText)) return null;
  if (focus.offset !== 0 && focus.offset !== selectedText.text.length) {
    return null;
  }

  return selectedText;
};

const SINGLE_LEAF_FROZEN_CACHE = new WeakMap<
  DOMLeafSpec,
  Map<string, DOMLeafSpec>
>();

const composeSingleFrozenLeafSpec = (
  rawSpec: DOMLeafSpec,
  pluginClass: string | undefined
): DOMLeafSpec => {
  let byClass = SINGLE_LEAF_FROZEN_CACHE.get(rawSpec);
  const key = pluginClass ?? '';
  const cached = byClass?.get(key);

  if (cached) return cached;

  const tags =
    rawSpec.tags.length > 0
      ? attachPluginClassToLeafTags(rawSpec.tags, pluginClass)
      : rawSpec.tags;
  const className =
    rawSpec.tags.length === 0 && pluginClass
      ? rawSpec.className
        ? `${pluginClass} ${rawSpec.className}`
        : pluginClass
      : rawSpec.className;
  const composed: DOMLeafSpec = Object.freeze({
    attrs: rawSpec.attrs,
    className,
    style: rawSpec.style,
    tags: Object.freeze(tags),
  });

  byClass ??= new Map();
  byClass.set(key, composed);
  SINGLE_LEAF_FROZEN_CACHE.set(rawSpec, byClass);

  return composed;
};

export const createPlateLeafDomSpecResolver = ({
  hasRenderLeafProp,
  leafAttributeKeys,
  leafEntries,
  modelEditor,
  textInjectionMatcher,
}: Readonly<{
  hasRenderLeafProp: boolean;
  leafAttributeKeys: readonly string[];
  leafEntries: readonly LeafSpecEntry[];
  modelEditor: Editor;
  textInjectionMatcher: LeafTextInjectionMatcher;
}>) => {
  const canAttempt = (): boolean =>
    !hasRenderLeafProp && !textInjectionMatcher.hasAll;
  const intrinsicLeafCache = new Map<LeafSpecEntry, DOMLeafSpec>();
  let cachedHardBoundaryVersion = -1;
  let cachedHardBoundaryText: Text | null = null;
  const isActiveHardBoundary = (markKey: string, textNode?: Text): boolean => {
    const version = getSnapshotVersion(modelEditor);

    if (version !== cachedHardBoundaryVersion) {
      cachedHardBoundaryVersion = version;
      cachedHardBoundaryText = readActiveHardAffinityBoundaryText(modelEditor);
    }

    if (!cachedHardBoundaryText) return false;
    if (textNode) return cachedHardBoundaryText === textNode;

    return isMarkActive(cachedHardBoundaryText, markKey);
  };

  const getFrozenIntrinsicLeafSpec = (entry: LeafSpecEntry): DOMLeafSpec => {
    let cached = intrinsicLeafCache.get(entry);

    if (!cached) {
      const tag = entry.tag ?? 'span';
      const pluginClass = entry.className || undefined;

      cached = Object.freeze({
        tags: Object.freeze([
          pluginClass ? Object.freeze({ className: pluginClass, tag }) : tag,
        ]),
      });
      intrinsicLeafCache.set(entry, cached);
    }

    return cached;
  };

  const resolveLeaf = (
    marks: Record<string, unknown>,
    context?: Readonly<{ text?: Text }>
  ): DOMLeafSpec | null => {
    if (hasRenderLeafProp || textInjectionMatcher.hasAll) return null;
    if (textInjectionMatcher.match(marks)) return null;
    for (const key of leafAttributeKeys) {
      if (isMarkActive(marks, key)) return null;
    }

    let firstActiveEntry: LeafSpecEntry | null = null;
    let firstRawSpec: DOMLeafSpec | null = null;
    let multiActive = false;

    for (const entry of leafEntries) {
      if (!isMarkActive(marks, entry.key)) continue;
      if (
        isPluginEditOnly(entry.editOnly, 'render') ||
        entry.hasRenderAttributes ||
        (entry.selectionAffinity === 'hard' &&
          isActiveHardBoundary(entry.key, context?.text))
      ) {
        return null;
      }

      const isComponentRenderer =
        entry.component !== undefined && typeof entry.component !== 'string';

      let rawSpec: DOMLeafSpec | null;

      if (isComponentRenderer) {
        const componentDomSpec = getComponentDomSpec(entry.component);

        if (!componentDomSpec) return null;

        rawSpec = componentDomSpec({ leaf: marks }) as DOMLeafSpec | null;
      } else if (typeof entry.renderDomSpec === 'function') {
        rawSpec = entry.renderDomSpec({ leaf: marks }) as DOMLeafSpec | null;
      } else {
        rawSpec = getFrozenIntrinsicLeafSpec(entry);
      }

      if (!isValidDOMLeafSpec(rawSpec)) return null;

      if (!firstActiveEntry) {
        firstActiveEntry = entry;
        firstRawSpec = rawSpec;
        continue;
      }

      multiActive = true;
      break;
    }

    if (!firstActiveEntry || !firstRawSpec) {
      return EMPTY_LEAF_SPEC;
    }

    if (!multiActive) {
      const isIntrinsic =
        firstActiveEntry.component === undefined &&
        typeof firstActiveEntry.renderDomSpec !== 'function';

      if (isIntrinsic) {
        return firstRawSpec;
      }

      if (isDeeplyFrozenLeafSpec(firstRawSpec)) {
        return composeSingleFrozenLeafSpec(
          firstRawSpec,
          firstActiveEntry.className || undefined
        );
      }
    }

    const tags: DOMLeafTagSpec[] = [];
    let outerClassName: string | undefined;
    let outerStyle: Record<string, string | number | undefined> | undefined;
    let outerAttrs: Record<string, DOMSpecAttributeValue> | undefined;

    // Match pipeRenderLeaf tag nesting: entry 0 wraps innermost, entry N-1 wraps outermost.
    for (let i = leafEntries.length - 1; i >= 0; i -= 1) {
      const entry = leafEntries[i];

      if (!isMarkActive(marks, entry.key)) continue;
      if (
        isPluginEditOnly(entry.editOnly, 'render') ||
        entry.hasRenderAttributes ||
        (entry.selectionAffinity === 'hard' &&
          isActiveHardBoundary(entry.key, context?.text))
      ) {
        return null;
      }

      const isComponentRenderer =
        entry.component !== undefined && typeof entry.component !== 'string';

      let rawSpec: DOMLeafSpec | null;

      if (entry === firstActiveEntry) {
        rawSpec = firstRawSpec;
      } else if (isComponentRenderer) {
        const componentDomSpec = getComponentDomSpec(entry.component);

        if (!componentDomSpec) return null;

        rawSpec = componentDomSpec({ leaf: marks }) as DOMLeafSpec | null;
      } else if (typeof entry.renderDomSpec === 'function') {
        rawSpec = entry.renderDomSpec({ leaf: marks }) as DOMLeafSpec | null;
      } else {
        rawSpec = {
          tags: [entry.tag ?? 'span'],
        };
      }

      if (!isValidDOMLeafSpec(rawSpec)) return null;

      const pluginClass =
        entry === firstActiveEntry &&
        entry.component === undefined &&
        typeof entry.renderDomSpec !== 'function'
          ? undefined
          : entry.className || undefined;

      if (rawSpec.tags.length > 0) {
        tags.push(...attachPluginClassToLeafTags(rawSpec.tags, pluginClass));
      } else if (pluginClass) {
        outerClassName = outerClassName
          ? `${outerClassName} ${pluginClass}`
          : pluginClass;
      }

      if (rawSpec.className) {
        outerClassName = outerClassName
          ? `${outerClassName} ${rawSpec.className}`
          : rawSpec.className;
      }
      if (rawSpec.style) {
        outerStyle = outerStyle
          ? { ...outerStyle, ...rawSpec.style }
          : { ...rawSpec.style };
      }
      if (rawSpec.attrs) {
        outerAttrs = outerAttrs
          ? { ...outerAttrs, ...rawSpec.attrs }
          : { ...rawSpec.attrs };
      }
    }

    return {
      attrs: outerAttrs,
      className: outerClassName,
      style: outerStyle,
      tags,
    };
  };

  return { canAttempt, resolveLeaf };
};
