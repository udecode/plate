import React, { createElement, Fragment } from 'react';

import {
  type CompiledKit,
  type DOMElementSpecHint,
  type DOMLeafSpecHint,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type TextNode,
} from '../core';
import { editOnly } from '../core/edit-only';
import { isObj, isString } from '../core/plugin-utils';
import type { DOMSpec, WidgetHoleInfo } from '../dom';
import { escapeHtmlAttr, VOID_TAGS } from '../html/core-html';
import {
  getRenderElementDomSpecFn,
  isInjectEntryDisabledInReadOnly,
  isValidReactComponent,
  matchesInjectTargetPlugin,
  TABLE_INLINE_CHILD_TYPES,
} from '../react/plate-view-shared';
import { hasReactMarks, readMarkProps } from './registry-marks';

const REACT_MEMO_TYPE = Symbol.for('react.memo');
const REACT_FORWARD_REF_TYPE = Symbol.for('react.forward_ref');
const LEAF_CHILD_SENTINEL = Symbol('editor.leaf.child');

const SKIP_LEAF_ATTRS =
  /*#__PURE__*/
  new Set(
    'children dangerouslySetInnerHTML data-editor-dom-sync data-editor-dom-sync-reason data-editor-leaf data-editor-node data-editor-node-key key ref suppressContentEditableWarning'.split(
      ' '
    )
  );

function containsLeafSentinel(node: unknown, depth = 0): boolean {
  if (node === LEAF_CHILD_SENTINEL) return true;
  if (depth > 16 || !isObj(node)) return false;
  if (Array.isArray(node)) {
    return node.some((item) => containsLeafSentinel(item, depth + 1));
  }
  if (React.isValidElement(node)) {
    if (
      containsLeafSentinel(
        (node.props as { readonly children?: unknown } | null)?.children,
        depth + 1
      )
    ) {
      return true;
    }
    if (!isString(node.type)) {
      const unwrapped = unwrapReactElement(node, depth);
      if (unwrapped !== null && unwrapped !== undefined) {
        return containsLeafSentinel(unwrapped, depth + 1);
      }
    }
  }
  return false;
}

interface ExtractedTagLayer {
  readonly attrs?: Record<string, string | undefined>;
  readonly className?: string;
  readonly style?: Record<string, string | number | undefined>;
  readonly tag: string;
}

function unwrapReactElement(
  el: React.ReactElement,
  depth: number
): React.ReactNode {
  if (depth > 16) return null;
  const elType = el.type as unknown;
  if (elType === Fragment) {
    return (el.props as { readonly children?: React.ReactNode }).children;
  }
  try {
    if (typeof elType === 'function') {
      if (
        (elType as { prototype?: { isReactComponent?: unknown } }).prototype
          ?.isReactComponent
      ) {
        return null;
      }
      return (elType as (p: unknown) => React.ReactNode)(el.props);
    }
    if (isObj(elType)) {
      const rec = elType as {
        readonly $$typeof?: symbol;
        readonly render?: (props: unknown, ref: unknown) => React.ReactNode;
        readonly type?: unknown;
      };
      if (rec.$$typeof === REACT_MEMO_TYPE && typeof rec.type === 'function') {
        return (rec.type as (p: unknown) => React.ReactNode)(el.props);
      }
      if (
        rec.$$typeof === REACT_FORWARD_REF_TYPE &&
        typeof rec.render === 'function'
      ) {
        return rec.render(el.props, null);
      }
    }
  } catch {
    return null;
  }
  return null;
}

function extractDomProps(
  props: Record<string, unknown>,
  skipSet: ReadonlySet<string>,
  strict: boolean
): Omit<ExtractedTagLayer, 'tag'> | null {
  let className: string | undefined;
  let style: Record<string, string | number | undefined> | undefined;
  let attrs: Record<string, string | undefined> | undefined;
  for (const [k, v] of Object.entries(props)) {
    if (skipSet.has(k) || v === undefined || v === null) continue;
    if (strict) {
      if (
        k === 'ref' ||
        k === 'dangerouslySetInnerHTML' ||
        /^on[A-Z]/.test(k)
      ) {
        return null;
      }
      if (k === 'contentEditable') {
        if (v === false || v === 'false') return null;
        continue;
      }
    } else if (v === false || /^on[A-Z]/.test(k)) {
      continue;
    }
    if (k === 'className') {
      if (!isString(v)) {
        if (strict) return null;
        continue;
      }
      const trimmed = v.trim();
      if (trimmed) className = trimmed;
      continue;
    }
    if (k === 'style') {
      if (typeof v !== 'object' || Array.isArray(v)) {
        if (strict) return null;
        continue;
      }
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        if (sv === undefined || sv === null) continue;
        if (isString(sv)) {
          style ??= {};
          style[sk] = sv;
        } else if (typeof sv === 'number' && (!strict || Number.isFinite(sv))) {
          style ??= {};
          style[sk] =
            !strict ||
            sv === 0 ||
            sk.startsWith('--') ||
            UNITLESS_CSS_RE.test(sk)
              ? sv
              : `${sv}px`;
        } else if (strict) {
          return null;
        }
      }
      continue;
    }
    if (isString(v) || typeof v === 'number' || typeof v === 'boolean') {
      if (strict && v === false && k !== 'spellCheck' && k !== 'draggable') {
        continue;
      }
      const attrName = strict
        ? k === 'spellCheck'
          ? 'spellcheck'
          : k === 'tabIndex'
            ? 'tabindex'
            : k
        : k;
      attrs ??= {};
      attrs[attrName] = v === true ? 'true' : String(v);
      continue;
    }
    if (strict) return null;
  }
  return {
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
  };
}

function extractLeafChain(
  node: unknown,
  out: ExtractedTagLayer[],
  depth = 0
): void {
  if (depth > 20 || node === LEAF_CHILD_SENTINEL || !node) return;
  if (Array.isArray(node)) {
    for (const child of node) {
      if (containsLeafSentinel(child)) {
        extractLeafChain(child, out, depth + 1);
        return;
      }
    }
    return;
  }
  if (!React.isValidElement(node)) return;
  if (!isString(node.type)) {
    const unwrapped = unwrapReactElement(node, depth);
    if (unwrapped !== null && unwrapped !== undefined) {
      extractLeafChain(unwrapped, out, depth + 1);
    }
    return;
  }
  const props = (node.props ?? {}) as Record<string, unknown>;
  out.push({
    ...extractDomProps(props, SKIP_LEAF_ATTRS, false),
    tag: node.type.toLowerCase(),
  });
  extractLeafChain(props.children, out, depth + 1);
}

function extractLeafSpecFromRenderers(
  leaf: TextNode,
  path: Path,
  renderLeaf?: (props: any) => React.ReactNode,
  renderText?: (props: any) => React.ReactNode
): DOMLeafSpecHint {
  let tree: React.ReactNode = LEAF_CHILD_SENTINEL as unknown as React.ReactNode;
  try {
    if (typeof renderLeaf === 'function') {
      tree = renderLeaf({
        attributes: { 'data-editor-leaf': true },
        children: tree,
        leaf,
        path,
        text: leaf,
      });
    }
    if (typeof renderText === 'function') {
      tree = renderText({
        attributes: { 'data-editor-node': 'text' },
        children: tree,
        text: leaf,
      });
    }
  } catch {
    return {};
  }

  const chain: ExtractedTagLayer[] = [];
  extractLeafChain(tree, chain);
  if (chain.length === 0) return {};

  let outer: DOMLeafSpecHint = {};
  let i = 0;
  for (; i < chain.length && chain[i].tag === 'span'; i += 1) {
    outer = mergeLeafSpecs(outer, chain[i]);
  }
  const tags: Array<
    | string
    | {
        readonly attrs?: Readonly<Record<string, string | undefined>>;
        readonly className?: string;
        readonly style?: Readonly<Record<string, string | number | undefined>>;
        readonly tag: string;
      }
  > = [];
  for (let j = chain.length - 1; j >= i; j -= 1) {
    const l = chain[j];
    tags.push(!l.attrs && !l.className && !l.style ? l.tag : l);
  }
  return tags.length ? { ...outer, tags } : outer;
}

const ELEMENT_CHILD_SENTINEL = Symbol('editor.element.child');
const ELEMENT_PROBE_ATTR = 'data-editor-element-probe';
const ELEMENT_PROBE_ABORT =
  /*#__PURE__*/
  new Error('editor.element.probe.abort');
const EDITOR_ELEMENT_WRAPPER_SYMBOL = Symbol.for('editor.element.wrapper');
const NON_NATIVE_ELEMENT_TAGS =
  /*#__PURE__*/
  new Set(
    'audio br button canvas embed hr iframe img input select svg table tbody td textarea tfoot th thead tr video'.split(
      ' '
    )
  );
const SKIP_ELEMENT_PROBE_ATTRS =
  /*#__PURE__*/
  new Set(
    `children data-editor-node data-editor-node-key data-node-key data-node-type ${ELEMENT_PROBE_ATTR} key suppressContentEditableWarning`.split(
      ' '
    )
  );
const EDITOR_ELEMENT_WRAPPER_SKIP_PROPS =
  /*#__PURE__*/
  new Set(
    'as attributes children className editor element inline node nodeKey nodeProps path plugin ref slots style'.split(
      ' '
    )
  );

export function canProbeRenderElementPurely(
  renderElement: ((props: any) => React.ReactNode) | undefined
): renderElement is (props: any) => React.ReactNode {
  if (typeof renderElement !== 'function') return false;
  return (
    (renderElement as { readonly __platePureSpec?: boolean })
      .__platePureSpec === true &&
    !(renderElement as { prototype?: { isReactComponent?: unknown } }).prototype
      ?.isReactComponent
  );
}

function resolveRenderElementStaticSpec(
  el: ElementNode,
  path: Path,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  editor: Editor
): DOMElementSpecHint | null {
  const domSpecFn = getRenderElementDomSpecFn(renderElement);
  if (domSpecFn) {
    try {
      const spec = domSpecFn({ editor, element: el, path });
      return spec ?? null;
    } catch {
      return null;
    }
  }
  return extractStaticElementSpec(el, path, renderElement, editor);
}

const UNITLESS_CSS_RE =
  /^(animationIterationCount|aspectRatio|borderImage(Outset|Slice|Width)|box(Flex|FlexGroup|OrdinalGroup)|column(Count|s)|fillOpacity|flex(Grow|Negative|Order|Positive|Shrink)?|floodOpacity|fontWeight|grid(Area|(Column|Row)(End|Span|Start)?)|line(Clamp|Height)|opacity|order|orphans|scale|stopOpacity|stroke(Dashoffset|Miterlimit|Opacity|Width)|tabSize|widows|zIndex|zoom)$/;

function makeElementProbeArgs(
  el: ElementNode,
  path: Path,
  editor: Editor,
  extraAttrs: Record<string, string>,
  children: unknown,
  slots: Record<string, unknown>
) {
  return {
    attributes: { 'data-editor-node': 'element', ...extraAttrs },
    children,
    editor,
    element: el,
    node: el,
    path,
    slots,
  };
}

function extractStaticElementSpec(
  el: ElementNode,
  path: Path,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  editor: Editor
): DOMElementSpecHint | null {
  if (
    !canProbeRenderElementPurely(renderElement) ||
    editor.kit.schema.isVoid(el.type) ||
    el.type === 'table' ||
    TABLE_INLINE_CHILD_TYPES.has(el.type)
  ) {
    return null;
  }
  const probeSlots = new Proxy(
    {},
    {
      get(_, prop) {
        if (prop !== 'children') throw ELEMENT_PROBE_ABORT;
        return (range?: { readonly from?: number; readonly to?: number }) => {
          if (range?.from !== undefined || range?.to !== undefined) {
            throw ELEMENT_PROBE_ABORT;
          }
          return ELEMENT_CHILD_SENTINEL;
        };
      },
    }
  );
  let tree: React.ReactNode;
  try {
    let out: React.ReactNode = renderElement(
      makeElementProbeArgs(
        el,
        path,
        editor,
        { [ELEMENT_PROBE_ATTR]: '1' },
        ELEMENT_CHILD_SENTINEL,
        probeSlots
      )
    );
    for (
      let depth = 0;
      depth < 4 && React.isValidElement(out) && typeof out.type === 'function';
      depth += 1
    ) {
      const fn = out.type as ((props: any) => React.ReactNode) & {
        readonly prototype?: { readonly isReactComponent?: unknown };
      };
      if (fn.prototype?.isReactComponent) return null;
      if (
        fn.name === 'EditorElement' ||
        (fn as unknown as Record<symbol, unknown>)[
          EDITOR_ELEMENT_WRAPPER_SYMBOL
        ] === true
      ) {
        const wp = (out.props ?? {}) as Record<string, unknown>;
        const attrObj = wp.attributes as Record<string, unknown> | undefined;
        if (
          wp.ref !== undefined ||
          wp.children !== ELEMENT_CHILD_SENTINEL ||
          !isObj(attrObj)
        ) {
          return null;
        }
        const nextProps: Record<string, unknown> = { ...attrObj };
        for (const [wk, wv] of Object.entries(wp)) {
          if (!EDITOR_ELEMENT_WRAPPER_SKIP_PROPS.has(wk)) nextProps[wk] = wv;
        }
        nextProps.className = [
          `editor-${el.type.replace(/_/g, '-')}`,
          attrObj.className,
          wp.className,
        ]
          .filter((c): c is string => isString(c) && c.length > 0)
          .join(' ');
        const asObj = (v: unknown) =>
          isObj(v) && !Array.isArray(v) ? v : undefined;
        const aStyle = asObj(attrObj.style);
        const wStyle = asObj(wp.style);
        if (aStyle || wStyle) nextProps.style = { ...aStyle, ...wStyle };
        out = createElement(
          isString(wp.as) && wp.as ? wp.as : 'div',
          nextProps,
          ELEMENT_CHILD_SENTINEL as unknown as React.ReactNode
        );
      } else {
        if (!canProbeRenderElementPurely(fn)) return null;
        out = fn(out.props);
      }
    }
    tree = out;
  } catch {
    return null;
  }
  if (!React.isValidElement(tree) || !isString(tree.type)) {
    return null;
  }
  const tag = tree.type.toLowerCase();
  const props = (tree.props ?? {}) as Record<string, unknown>;
  if (
    NON_NATIVE_ELEMENT_TAGS.has(tag) ||
    props[ELEMENT_PROBE_ATTR] !== '1' ||
    props.children !== ELEMENT_CHILD_SENTINEL
  ) {
    return null;
  }
  const extracted = extractDomProps(props, SKIP_ELEMENT_PROBE_ATTRS, true);
  return extracted ? { ...extracted, tag } : null;
}

function mergeLeafSpecs(
  a: DOMLeafSpecHint,
  b: DOMLeafSpecHint
): DOMLeafSpecHint {
  const tags =
    a.tags || b.tags ? [...(a.tags ?? []), ...(b.tags ?? [])] : undefined;
  const className =
    a.className && b.className
      ? `${a.className} ${b.className}`
      : (a.className ?? b.className);
  const attrs = a.attrs || b.attrs ? { ...a.attrs, ...b.attrs } : undefined;
  const style = a.style || b.style ? { ...a.style, ...b.style } : undefined;
  return {
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
    ...(tags ? { tags } : {}),
  };
}

export function isPureStaticRegistryComponent(
  kit: CompiledKit,
  type: string,
  rawComp: unknown
): rawComp is (props: any) => React.ReactNode {
  return (
    !TABLE_INLINE_CHILD_TYPES.has(type) &&
    !kit.schema.isVoid(type) &&
    isValidReactComponent(rawComp) &&
    typeof (rawComp as { readonly domSpec?: unknown }).domSpec !== 'function' &&
    canProbeRenderElementPurely(rawComp as any)
  );
}

export function hasPureStaticRegistryComponent(kit: CompiledKit): boolean {
  if (!kit.components?.size) return false;
  for (const [type, rawComp] of kit.components) {
    if (isPureStaticRegistryComponent(kit, type, rawComp)) return true;
  }
  return false;
}

function probeRegistryStaticElementSpec(
  el: ElementNode,
  path: Path,
  editor: Editor
): DOMElementSpecHint | null {
  const rawComp = editor.kit.components?.get(el.type);
  if (!isPureStaticRegistryComponent(editor.kit, el.type, rawComp)) {
    return null;
  }
  return extractStaticElementSpec(el, path, rawComp, editor);
}

export function buildElementSpecFn(
  editor: Editor,
  getRenderElement: () => ((props: any) => React.ReactNode) | undefined
): NonNullable<DOMSpec['element']> {
  return (elNode, path) => {
    const spec = probeRegistryStaticElementSpec(elNode, path, editor) ??
      resolveRenderElementStaticSpec(
        elNode,
        path,
        getRenderElement(),
        editor
      ) ??
      editor.kit.domElementSpecs.get(elNode.type)?.(elNode, path) ?? {
        tag: editor.kit.schema.isInline(elNode.type) ? 'span' : 'div',
      };
    const cls = `editor-${elNode.type.replaceAll('_', '-')}`;
    return {
      ...spec,
      attrs: spec.attrs,
      className: spec.className?.split(' ').includes(cls)
        ? spec.className
        : [cls, spec.className].filter(Boolean).join(' '),
      style: editor.kit.schema.isInline(elNode.type)
        ? spec.style
        : { position: 'relative', ...spec.style },
    };
  };
}

export function buildLeafSpecFn(
  editor: Editor,
  getBaseLeaf: () => DOMSpec['leaf'] | undefined,
  getRenderLeaf: () => ((props: any) => React.ReactNode) | undefined,
  getRenderText: () => ((props: any) => React.ReactNode) | undefined
): NonNullable<DOMSpec['leaf']> {
  return (marks, text, path) => {
    const baseLeaf = getBaseLeaf();
    const curRenderLeaf = getRenderLeaf();
    const curRenderText = getRenderText();
    const fromReact =
      curRenderLeaf || curRenderText
        ? extractLeafSpecFromRenderers(text, path, curRenderLeaf, curRenderText)
        : {};
    const base = baseLeaf
      ? mergeLeafSpecs(baseLeaf(marks, text, path), fromReact)
      : fromReact;
    if (!hasReactMarks(editor.kit)) return base;
    const props = readMarkProps(
      editor,
      text,
      path,
      editor.read.view.isReadOnly()
    );
    return {
      ...mergeLeafSpecs(
        base,
        extractDomProps(props.attrs, SKIP_LEAF_ATTRS, false) ?? {}
      ),
      textHost: extractDomProps(props.text, SKIP_LEAF_ATTRS, false) ?? {},
      placement: props.placement,
      textKey: editor.read.key(text),
    };
  };
}

export function isRegistryWidgetElement(
  editor: Editor,
  nodeEl: ElementNode,
  resolvedPath: Path,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  baseElementSpec: ((element: ElementNode, path: Path) => unknown) | undefined
): boolean {
  const regComp = editor.kit.components?.get(nodeEl.type);
  const domSpec = getRenderElementDomSpecFn(regComp);
  if (domSpec) {
    try {
      if (domSpec({ editor, element: nodeEl, path: resolvedPath }) === null) {
        return true;
      }
    } catch {
      return true;
    }
  }
  const entry = editor.kit.pluginsByKey.get(nodeEl.type);
  const own = entry?.handle.spec;
  if (
    nodeEl.childRoots ||
    nodeEl.contentRoots ||
    editOnly(entry, 'render') ||
    own?.render?.attributes ||
    (own?.rules && 'selection' in own.rules) ||
    editor.kit.injects.some(
      ({ pluginKey, inject, targetPlugins }) =>
        inject.isElement === true &&
        matchesInjectTargetPlugin(targetPlugins, nodeEl.type) &&
        isInjectEntryDisabledInReadOnly(editor, pluginKey)
    )
  ) {
    return true;
  }
  if (
    isValidReactComponent(regComp) &&
    !domSpec &&
    !isPureStaticRegistryComponent(editor.kit, nodeEl.type, regComp)
  ) {
    return true;
  }
  const hint = editor.kit.domElementSpecs.get(nodeEl.type)?.(
    nodeEl,
    resolvedPath
  );
  if (
    hint &&
    VOID_TAGS.has(hint.tag) &&
    !editor.kit.schema.isVoid(nodeEl.type)
  ) {
    return true;
  }
  if (isPureStaticRegistryComponent(editor.kit, nodeEl.type, regComp)) {
    return (
      extractStaticElementSpec(nodeEl, resolvedPath, regComp, editor) === null
    );
  }
  if (!isValidReactComponent(renderElement)) return false;
  if (baseElementSpec) {
    return baseElementSpec(nodeEl, resolvedPath) == null;
  }
  return (
    resolveRenderElementStaticSpec(
      nodeEl,
      resolvedPath,
      renderElement,
      editor
    ) === null
  );
}

export function probeSsrExternalWidget(
  editor: Editor,
  root: string | undefined,
  el: ElementNode,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  ssrExternalMarkers: Array<{ readonly html: string; readonly marker: string }>
): string | undefined {
  if (
    !canProbeRenderElementPurely(renderElement) ||
    el.children.length !== 1 ||
    !isTextNode(el.children[0])
  ) {
    return undefined;
  }
  const behavior = editor.kit.schema.getElementBehavior(el.type);
  if (behavior.void || behavior.inline) return undefined;
  const elPath = editor.read.nodes.path(el, root) ?? [0];
  let ariaLabel: string | null = null;
  const noop = () => null;
  try {
    void renderElement(
      makeElementProbeArgs(el, elPath, editor, {}, null, {
        children: noop,
        contentBoundary: noop,
        contentRoot: noop,
        externalText: (opts?: { readonly ariaLabel?: unknown }) => {
          const { ariaLabel: label } = opts ?? {};
          if (isString(label) && label.trim()) ariaLabel = label;
          return null;
        },
      })
    );
  } catch {
    // ignore partial probe throw if externalText already captured ariaLabel
  }
  if (!ariaLabel) return undefined;
  const marker = `<span data-ext-ssr="${ssrExternalMarkers.length}"></span>`;
  ssrExternalMarkers.push({
    html: `<span data-widget-static="true" aria-label="${escapeHtmlAttr(ariaLabel)}" contenteditable="false" data-editor-external-text="" data-editor-external-text-path="${escapeHtmlAttr(elPath.join(','))}" data-foreign-surface="external-text" role="group" style="display:block"></span>`,
    marker,
  });
  return marker;
}

export function buildPreRenderedHoles(
  editor: Editor,
  root: string | undefined,
  renderElement?: (props: any) => React.ReactNode
): Map<NodeKey, WidgetHoleInfo> | null {
  const blocks = editor.read.children(root);
  if (blocks.length === 0 || blocks.length > 64) return null;
  const canProbeStatic = canProbeRenderElementPurely(renderElement);
  const map = new Map<NodeKey, WidgetHoleInfo>();
  for (let i = 0; i < blocks.length; i += 1) {
    const node = blocks[i];
    if (!isElementNode(node)) continue;
    if (
      editor.kit.schema.isVoid(node.type) ||
      'childRoots' in node ||
      'contentRoots' in node ||
      (canProbeStatic &&
        renderElement &&
        extractStaticElementSpec(node, [i], renderElement, editor) !== null)
    ) {
      continue;
    }
    const key = editor.read.key(node, root);
    if (key === null) continue;
    const container = document.createElement(
      editor.kit.schema.isInline(node.type) ? 'span' : 'div'
    );
    container.setAttribute('data-widget-portal', 'true');
    container.style.display = 'contents';
    map.set(key, {
      container,
      contentDOM: null,
      key,
      node,
    });
  }
  return map.size > 0 ? map : null;
}

export function hasDynamicDomSpecRegistryComponent(kit: CompiledKit): boolean {
  if (!kit.components?.size) return false;
  for (const rawComp of kit.components.values()) {
    if (getRenderElementDomSpecFn(rawComp)) return true;
  }
  return false;
}
