import {
  type CompiledPlugins,
  componentFacet,
  domElementSpecFacet,
  type DOMLeafSpecHint,
  editingRuleFacet,
  type Editor,
  editOnlyFacet,
  type ElementNode,
  facet,
  injectFacet,
  nodeKey,
  type Path,
} from '../../../core';
import { editOnly } from '../../../core/edit-only';
import { VOID_TAGS } from '../../../core/render-spec';
import type { DOMSpec } from '../../../dom';
import {
  componentDomSpec,
  isInjectEntryDisabledInReadOnly,
  isValidReactComponent,
  matchesInjectTargetPlugin,
} from '../../../react/plate-view-shared';
import { reactRenderFacet } from '../../react/react-facets';
import { readMarkProps } from './marks';

const SKIP_LEAF_ATTRS =
  /*#__PURE__*/
  new Set([
    'children',
    'dangerouslySetInnerHTML',
    'data-editor-dom-sync',
    'data-editor-dom-sync-reason',
    'data-editor-leaf',
    'data-editor-node',
    'data-editor-node-key',
    'key',
    'ref',
    'suppressContentEditableWarning',
  ]);

function markAttributes(props: Record<string, unknown>): DOMLeafSpecHint {
  let attrs: Record<string, string> | undefined;
  for (const [name, value] of Object.entries(props)) {
    if (
      name === 'className' ||
      SKIP_LEAF_ATTRS.has(name) ||
      /^on[A-Z]/.test(name)
    ) {
      continue;
    }
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      value === true
    ) {
      (attrs ??= {})[name] = String(value);
    }
  }
  const className =
    typeof props.className === 'string'
      ? props.className.trim() || undefined
      : undefined;
  const style =
    props.style &&
    typeof props.style === 'object' &&
    Object.keys(props.style).length > 0
      ? (props.style as DOMLeafSpecHint['style'])
      : undefined;
  return {
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
  };
}

export function buildElementSpecFn(
  editor: Editor
): NonNullable<DOMSpec['element']> {
  return (elNode, path) => {
    const spec = facet(editor, domElementSpecFacet).get(elNode.type)?.(
      elNode,
      path
    ) ?? {
      tag: editor.state.schema.isInline(elNode.type) ? 'span' : 'div',
    };
    const cls = `editor-${elNode.type.replaceAll('_', '-')}`;
    return {
      ...spec,
      attrs: spec.attrs,
      className: spec.className?.split(' ').includes(cls)
        ? spec.className
        : [cls, spec.className].filter(Boolean).join(' '),
      style: editor.state.schema.isInline(elNode.type)
        ? spec.style
        : { position: 'relative', ...spec.style },
    };
  };
}

export function buildLeafSpecFn(
  editor: Editor,
  getBaseLeaf: () => DOMSpec['leaf'] | undefined
): NonNullable<DOMSpec['leaf']> {
  return (marks, text, path) => {
    const base = getBaseLeaf()?.(marks, text, path);
    const props = readMarkProps(editor, text, path, editor.state.readOnly);
    const mark = markAttributes(props.attrs);
    const textHost = markAttributes(props.text);
    const attrs =
      base?.attrs || mark.attrs ? { ...base?.attrs, ...mark.attrs } : undefined;
    const style =
      base?.style || mark.style ? { ...base?.style, ...mark.style } : undefined;
    return {
      ...base,
      ...(attrs ? { attrs } : {}),
      ...(style ? { style } : {}),
      className:
        [base?.className, mark.className].filter(Boolean).join(' ') ||
        undefined,
      textHost:
        textHost.attrs || textHost.className || textHost.style
          ? textHost
          : undefined,
      placement: props.placement,
      textKey: nodeKey(editor, text),
    };
  };
}

export function isRegistryWidgetElement(
  editor: Editor,
  nodeEl: ElementNode,
  resolvedPath: Path
): boolean {
  const regComp = facet(editor, componentFacet).get(nodeEl.type);
  const domSpec = componentDomSpec(regComp);
  if (domSpec) {
    try {
      if (domSpec({ editor, element: nodeEl, path: resolvedPath }) === null) {
        return true;
      }
    } catch {
      return true;
    }
  }
  const renderEntry = facet(editor, reactRenderFacet).find(
    (r) => r.type === nodeEl.type || r.pluginKey === nodeEl.type
  );
  const hasSelectionRule = facet(editor, editingRuleFacet).some(
    (r) => r.type === nodeEl.type && Boolean(r.selection)
  );
  if (
    nodeEl.childRoots ||
    nodeEl.contentRoots ||
    editOnly(facet(editor, editOnlyFacet), nodeEl.type, 'render') ||
    renderEntry?.render?.attributes ||
    hasSelectionRule ||
    facet(editor, injectFacet).some(
      ({ inject, pluginKey, targetPlugins }) =>
        inject.isElement === true &&
        matchesInjectTargetPlugin(targetPlugins, nodeEl.type) &&
        isInjectEntryDisabledInReadOnly(editor, pluginKey)
    )
  ) {
    return true;
  }
  if (isValidReactComponent(regComp) && !domSpec) {
    return true;
  }
  const hint = facet(editor, domElementSpecFacet).get(nodeEl.type)?.(
    nodeEl,
    resolvedPath
  );
  if (
    hint &&
    VOID_TAGS.has(hint.tag) &&
    !editor.state.schema.isVoid(nodeEl.type)
  ) {
    return true;
  }
  return false;
}

export function hasDynamicDomSpecRegistryComponent(
  plugins: CompiledPlugins
): boolean {
  const comps = plugins.getFacet(componentFacet);
  if (!comps.size) return false;
  for (const rawComp of comps.values()) {
    if (componentDomSpec(rawComp)) return true;
  }
  return false;
}
