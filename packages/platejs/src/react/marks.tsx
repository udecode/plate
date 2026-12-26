import {
  type ComponentType,
  createElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import {
  type CompiledPlugins,
  componentFacet,
  defineFacet,
  domLeafSpecFacet,
  type DOMLeafSpecHint,
  type Editor,
  editOnlyFacet,
  type Facet,
  hasPlugin,
  injectFacet,
  isTextNode,
  MARK_VIEW_FACET_NAME,
  nodeGet,
  nodeKey,
  nodesGet,
  type Path,
  pathEquals,
  type Plugin,
  type Precedence,
  provide,
  resolveDOMNode,
  schemaFacet,
  selectionGet,
  type TextNode,
} from '../core';
import { editOnly as isEditOnly } from '../core/edit-only';
import { isFunction, isObj } from '../core/plugin-utils';
import { forEachInjectProp } from '../core/render-spec';
import type { DOMSpec } from '../dom';
import {
  isContractMarkViewSpec,
  markViewContractPlugin,
  SlotContent,
} from './block-slots';
import type { MarkViewSpec as ContractMarkViewSpec } from './contracts';
import {
  EMPTY_MARK_HOSTS,
  isValidReactComponent,
  type MarkHostStoreLike,
  mergeNodeAttrs,
  NOOP,
  normalizeRoot,
  toLeafSpecHint,
} from './plate-view-shared';
import { type ReactRenderEntry, reactRenderFacet } from './react-facets';
import { withViewFacetKind } from './view-facet-kind';
import { isReactOwnedDomNode } from './widget-host';

export const readRenderAttrs = (
  plugins: CompiledPlugins,
  key: string,
  ctx: Record<string, unknown>,
  target: Record<string, unknown>,
  ro = false
) => {
  const eo = ro ? plugins.getFacet(editOnlyFacet) : undefined;
  for (const re of plugins.getFacet(reactRenderFacet)) {
    if (
      (re.type === key || re.pluginKey === key) &&
      !(eo && isEditOnly(eo, re.pluginKey, 'render'))
    ) {
      const raw = re.render?.attributes;
      mergeNodeAttrs(target, isFunction(raw) ? raw(ctx) : raw);
    }
  }
};

const findLeafDom = (host: HTMLElement): HTMLElement | null => {
  for (const list of [
    host.querySelectorAll('[data-editor-leaf],[data-editor-zero-width]'),
    host.children,
  ]) {
    for (const el of list) {
      if (el instanceof HTMLElement && !isReactOwnedDomNode(el)) return el;
    }
  }
  return null;
};

/** Props passed to a custom React mark view component. */
export interface MarkViewProps<TValue = unknown> {
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children: ReactNode;
  readonly editor: Editor;
  readonly leaf: TextNode;
  readonly nodeProps?: Readonly<Record<string, unknown>>;
  readonly path: Path;
  readonly text: TextNode;
  readonly value: TValue;
  readonly [key: string]: unknown;
}

/** Configuration for a DOM or React mark view plugin. */
export interface MarkViewSpec<TValue = unknown> {
  readonly component?: ComponentType<MarkViewProps<TValue>>;
  readonly mark: string;
  readonly placement?: 'leaf' | 'text';
  readonly spec?: (ctx: {
    readonly leaf: TextNode;
    readonly path: Path;
    readonly value: TValue;
  }) => DOMLeafSpecHint | null | undefined;
}

/** Compiled mark view entry stored in markViewFacet. */
export interface CompiledMarkViewEntry<TValue = unknown> {
  readonly component?: ComponentType<MarkViewProps<TValue>>;
  readonly mark: string;
  readonly placement: 'custom-leaf' | 'custom-text';
  readonly runtime?: {
    readonly ReactMarkPortals?: ComponentType<ReactMarkPortalsProps>;
    readonly buildLeafSpecFn?: typeof buildNativeLeafSpecFn;
  };
  readonly spec?: MarkViewSpec<TValue>['spec'];
}

/** Props passed to ReactMarkPortals for mounting custom mark portals. */
export interface ReactMarkPortalsProps {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly markHostStore?: MarkHostStoreLike;
  readonly markViews?: ReadonlyMap<string, CompiledMarkViewEntry<any>>;
  readonly readOnly: boolean;
  readonly root?: string;
}

/** Facet collecting compiled mark view entries contributed by plugins. */
export const markViewFacet: Facet<
  CompiledMarkViewEntry<any>,
  ReadonlyMap<string, CompiledMarkViewEntry<any>>
> =
  /*#__PURE__*/
  withViewFacetKind(
    /*#__PURE__*/
    defineFacet<
      CompiledMarkViewEntry<any>,
      ReadonlyMap<string, CompiledMarkViewEntry<any>>
    >(
      MARK_VIEW_FACET_NAME,
      (entries) => new Map(entries.map((e) => [e.mark, e]))
    ),
    (entries: ReadonlyMap<string, CompiledMarkViewEntry<any>>, ctx, editor) => {
      if (!entries.size) return;
      const rt = [...entries.values()].find((e) => e.runtime)?.runtime;
      const needsLeaf =
        [...entries.values()].some((e) => Boolean(e.component)) ||
        hasReactMarks(editor.state.plugins);
      if (needsLeaf) {
        const prev = ctx.leaf;
        ctx.leaf = (rt?.buildLeafSpecFn ?? buildNativeLeafSpecFn)(
          editor,
          entries,
          () => prev
        );
      }
      if (needsLeaf || hasPlugin(editor, 'code')) {
        ctx.portals.push((p) =>
          createElement(rt?.ReactMarkPortals ?? ReactMarkPortals, {
            ...p,
            key: 'native-marks',
            markViews: entries,
          })
        );
      }
    }
  );

const LEGACY_MARKS_CACHE =
  /*#__PURE__*/
  new WeakMap<
    CompiledPlugins,
    ReadonlyArray<{
      readonly key: string;
      readonly render?: ReactRenderEntry['render'];
    }>
  >();

function collectRenderMarks(plugins: CompiledPlugins) {
  let marks = LEGACY_MARKS_CACHE.get(plugins);
  if (marks) return marks;
  const out: Array<{
    readonly key: string;
    readonly render?: ReactRenderEntry['render'];
  }> = [];
  const seen = new Set<string>();
  const renders = plugins.getFacet(reactRenderFacet);
  const comps = plugins.getFacet(componentFacet);
  for (const r of renders) {
    if (isObj(r.render) && 'mark' in r.render) {
      seen.add(r.pluginKey);
      out.push({ key: r.pluginKey, render: r.render });
    }
  }
  const nodeKeys = new Set<string>();
  for (const s of plugins.getFacet(schemaFacet)) {
    const nk =
      s.kind === 'node'
        ? (s.node.type ?? s.pluginKey)
        : s.kind === 'raw' && isObj(s.schema) && isObj(s.schema.node)
          ? ((s.schema.node as { key?: string }).key ?? s.pluginKey)
          : undefined;
    if (nk) nodeKeys.add(nk);
  }
  for (const [key, comp] of comps) {
    if (
      key !== '*' &&
      !seen.has(key) &&
      !nodeKeys.has(key) &&
      isValidReactComponent(comp)
    ) {
      seen.add(key);
      out.push({
        key,
        render: renders.findLast((r) => r.pluginKey === key || r.type === key)
          ?.render,
      });
    }
  }
  marks = out;
  LEGACY_MARKS_CACHE.set(plugins, marks);
  return marks;
}

export const hasReactMarks = (plugins: CompiledPlugins): boolean =>
  collectRenderMarks(plugins).length > 0 ||
  plugins.getFacet(injectFacet).some(({ inject }) => inject.isLeaf === true);

function evaluateMarkLeaf(
  editor: Editor,
  entries: ReadonlyMap<string, CompiledMarkViewEntry<any>>,
  leaf: TextNode,
  path: Path,
  readOnly: boolean,
  contentDOM?: HTMLElement
) {
  const text: Record<string, unknown> = { 'data-editor-node': 'text' };
  const attrs: Record<string, unknown> = { 'data-editor-leaf': true };
  let child: ReactNode = contentDOM
    ? createElement(SlotContent, { contentDOM, path, readOnly })
    : null;
  let authored: Record<string, string> | undefined;
  let placement: 'custom-leaf' | 'custom-text' | undefined;
  let matched = false;
  const { plugins, schema } = editor.state;
  const eo = plugins.getFacet(editOnlyFacet);
  const comps = plugins.getFacet(componentFacet);
  const readAuth = () =>
    (authored ??= contentDOM
      ? Object.fromEntries(
          [...contentDOM.attributes]
            .filter((a) => a.name.startsWith('data-editor-authored-'))
            .map((a) => [a.name, a.value])
        )
      : {});
  const isActive = (k: string) =>
    leaf[k] != null &&
    leaf[k] !== false &&
    !(readOnly && isEditOnly(eo, k, 'render'));
  const hasDomSpec = (c: ComponentType<any>) =>
    'domSpec' in c &&
    typeof c.domSpec === 'function' &&
    c.domSpec({ leaf, marks: leaf, path, text: leaf }) != null;
  const handled = new Set<string>();
  const base = { editor, leaf, path, text: leaf };

  for (const [k, entry] of entries) {
    if (!isActive(k)) continue;
    const ov = comps.get(k);
    const comp =
      isValidReactComponent(ov) && !hasDomSpec(ov) ? ov : entry.component;
    if (!comp) continue;
    handled.add(k);
    placement ??= entry.placement;
    matched = true;
    if (!contentDOM) continue;
    const ra: Record<string, unknown> = {};
    readRenderAttrs(plugins, k, base, ra, readOnly);
    child = createElement(
      comp as ComponentType<any>,
      { ...base, attributes: { ...readAuth(), ...ra }, key: k, value: leaf[k] },
      child
    );
  }
  for (const { key, render } of collectRenderMarks(plugins)) {
    if (!isActive(key)) continue;
    const mark = render?.mark;
    for (const [t, raw] of [
      [text, mark?.textAttributes],
      [attrs, mark?.leafAttributes],
    ] as const) {
      if (!raw) continue;
      mergeNodeAttrs(
        t,
        typeof raw === 'function' ? raw({ ...base, attributes: t }) : raw
      );
      if (Object.values(t).some((v) => typeof v === 'function')) {
        placement = t === text ? 'custom-text' : 'custom-leaf';
        matched = true;
      }
    }
    if (handled.has(key)) continue;
    const comp = comps.get(key);
    if (!isValidReactComponent(comp) || hasDomSpec(comp)) continue;
    placement = mark?.placement === 'text' ? 'custom-text' : 'custom-leaf';
    matched = true;
    if (!contentDOM) continue;
    const rawA =
      typeof render?.attributes === 'function'
        ? render.attributes({ ...base, attributes: {} })
        : render?.attributes;
    child = createElement(
      comp,
      {
        ...base,
        attributes: { ...(isObj(rawA) ? rawA : {}), ...readAuth() },
        key,
      },
      child
    );
  }
  if (contentDOM) {
    forEachInjectProp(
      plugins,
      schema,
      leaf,
      path,
      false,
      readOnly,
      editor,
      () => attrs,
      (name, value) => {
        if (typeof value === 'function') {
          attrs[name] = value;
          matched = true;
        }
      }
    );
  }
  return { attrs, child, matched, placement, text };
}

const EMPTY_MARK_VIEWS: ReadonlyMap<string, CompiledMarkViewEntry<any>> =
  /*#__PURE__*/
  new Map();

const getMarkViews = (
  plugins: CompiledPlugins
): ReadonlyMap<string, CompiledMarkViewEntry<any>> => {
  for (const tok of plugins.facetValues.keys()) {
    if (tok.name === MARK_VIEW_FACET_NAME) return plugins.getFacet(tok);
  }
  return EMPTY_MARK_VIEWS;
};

/** Builds a DOMSpec leaf resolver merging React mark views and injects. */
export function buildNativeLeafSpecFn(
  editor: Editor,
  entriesOrGetBase:
    | ReadonlyMap<string, CompiledMarkViewEntry<any>>
    | (() => DOMSpec['leaf'] | undefined),
  maybeGetBase?: () => DOMSpec['leaf'] | undefined
): NonNullable<DOMSpec['leaf']> {
  const getBase =
    typeof entriesOrGetBase === 'function' ? entriesOrGetBase : maybeGetBase;
  const explicit =
    typeof entriesOrGetBase === 'function' ? undefined : entriesOrGetBase;
  return (marks, leaf, path) => {
    const base = getBase?.()?.(marks, leaf, path);
    if (
      !Object.keys(leaf).some(
        (k) => k !== 'text' && leaf[k] != null && leaf[k] !== false
      )
    ) {
      return base ?? {};
    }
    const ev = evaluateMarkLeaf(
      editor,
      explicit ?? getMarkViews(editor.state.plugins),
      leaf,
      path,
      editor.state.readOnly
    );
    const mark = toLeafSpecHint(ev.attrs);
    const textHost = toLeafSpecHint(ev.text);
    const placement =
      ev.placement ??
      (
        base as
          | { readonly placement?: 'custom-leaf' | 'custom-text' }
          | undefined
      )?.placement;
    const attrs =
      base?.attrs || mark.attrs ? { ...base?.attrs, ...mark.attrs } : undefined;
    const style =
      base?.style || mark.style ? { ...base?.style, ...mark.style } : undefined;
    const className =
      [base?.className, mark.className].filter(Boolean).join(' ') || undefined;
    const hasTextHost = Boolean(
      textHost.attrs || textHost.className || textHost.style
    );
    return !placement && !attrs && !style && !className && !hasTextHost
      ? (base ?? {})
      : {
          ...base,
          ...(attrs && { attrs }),
          ...(style && { style }),
          ...(className && { className }),
          ...(placement && { placement }),
          ...(hasTextHost && { textHost }),
          textKey: nodeKey(editor, leaf),
        };
  };
}

const GET_SERVER_MARK_SNAPSHOT = () => EMPTY_MARK_HOSTS;
const NOOP_MARK_SUB = () => NOOP;

const syncCodeBoundaries = (
  editor: Editor,
  editable: HTMLElement,
  root: string | undefined,
  boundaries: HTMLElement[]
) => {
  boundaries.splice(0).forEach((b) => b.remove());
  const sel = selectionGet(editor);
  if (
    sel?.kind !== 'text' ||
    normalizeRoot(sel.root) !== normalizeRoot(root) ||
    sel.anchor.offset !== sel.focus.offset ||
    !pathEquals(sel.anchor.path, sel.focus.path)
  ) {
    return;
  }
  const leaf = nodeGet(editor, sel.anchor.path, root);
  if (
    !leaf ||
    !isTextNode(leaf) ||
    !leaf.code ||
    (sel.anchor.offset !== 0 && sel.anchor.offset !== leaf.text.length)
  ) {
    return;
  }
  const host = resolveDOMNode(editor, sel.anchor.path);
  const code =
    host?.closest<HTMLElement>('code') ??
    host?.querySelector<HTMLElement>('code');
  if (!code || !editable.contains(code)) return;
  for (const pos of ['before', 'after'] as const) {
    const b = editable.ownerDocument.createElement('span');
    b.setAttribute('contenteditable', 'false');
    b.setAttribute('data-editor-spacer', 'true');
    b.textContent = '\uFEFF';
    code[pos](b);
    boundaries.push(b);
  }
};

function CodeMarkBoundaries({
  editable,
  editor,
  root,
}: ReactMarkPortalsProps): null {
  useEffect(() => {
    const boundaries: HTMLElement[] = [];
    const sync = () => {
      if (boundaries.length || hasPlugin(editor, 'code')) {
        syncCodeBoundaries(editor, editable, root, boundaries);
      }
    };
    sync();
    const unsub = editor.subscribeCommit((c) => {
      if (
        c.selectionChanged ||
        c.docChanged ||
        c.sessionSwapped ||
        c.kitChanged
      ) {
        sync();
      }
    });
    return () => {
      unsub();
      boundaries.splice(0).forEach((b) => b.remove());
    };
  }, [editable, editor, root]);
  return null;
}

function MarkPortalsBody({
  editor,
  markHostStore,
  markViews: explicitMarkViews,
  readOnly,
}: Omit<ReactMarkPortalsProps, 'editable' | 'root'>): ReactElement | null {
  const entries = explicitMarkViews ?? getMarkViews(editor.state.plugins);
  const hasComponents = useMemo(
    () =>
      [...entries.values()].some((e) => Boolean(e.component)) ||
      hasReactMarks(editor.state.plugins),
    [editor.state.plugins, entries]
  );
  const { hosts } = useSyncExternalStore(
    markHostStore ? markHostStore.subscribe : NOOP_MARK_SUB,
    markHostStore ? markHostStore.getSnapshot : GET_SERVER_MARK_SNAPSHOT,
    GET_SERVER_MARK_SNAPSHOT
  );
  if (!hasComponents || !hosts.length) return null;

  return createElement(
    Fragment,
    null,
    ...hosts.map((host) => {
      const key = host.dataset.editorNodeKey;
      const nodeEntry = key ? nodesGet(editor, key) : null;
      const contentDOM = findLeafDom(host);
      if (!key || !nodeEntry || !isTextNode(nodeEntry[0]) || !contentDOM) {
        return null;
      }
      const ev = evaluateMarkLeaf(
        editor,
        entries,
        nodeEntry[0],
        nodeEntry[1],
        readOnly,
        contentDOM
      );
      if (!ev.matched) return null;
      let { child } = ev;
      for (const props of [ev.attrs, ev.text]) {
        const handlers = Object.entries(props).filter(
          ([n, v]) =>
            typeof v === 'function' && (/^on[A-Z]/.test(n) || n === 'ref')
        );
        if (handlers.length) {
          child = createElement('span', Object.fromEntries(handlers), child);
        }
      }
      return createPortal(child, host, key);
    })
  );
}

/** Renders React portals for custom mark views and code mark boundaries. */
export const ReactMarkPortals = (
  props: ReactMarkPortalsProps
): ReactElement | null =>
  createElement(
    Fragment,
    null,
    createElement(CodeMarkBoundaries, props),
    createElement(MarkPortalsBody, props)
  );

/** Declares a DOM or React mark view plugin from a mark spec. */
export function markView(
  spec: ContractMarkViewSpec,
  options?: { readonly precedence?: Precedence }
): Plugin;
export function markView<TValue = unknown>(
  spec: MarkViewSpec<TValue>,
  options?: { readonly precedence?: Precedence }
): Plugin;
export function markView<TValue = unknown>(
  spec: ContractMarkViewSpec | MarkViewSpec<TValue>,
  options?: { readonly precedence?: Precedence }
): Plugin {
  if (isContractMarkViewSpec(spec)) {
    return markViewContractPlugin(spec, options);
  }
  if (!spec.mark || (!spec.spec && !spec.component)) {
    throw new Error(
      !spec.mark
        ? 'markView() requires a non-empty `mark` name.'
        : `markView("${spec.mark}") requires at least a \`spec\` or a \`component\`.`
    );
  }
  const rawDomSpec = (spec.component as { readonly domSpec?: unknown })
    ?.domSpec;
  const compSpec =
    !spec.spec && typeof rawDomSpec === 'function'
      ? (rawDomSpec as NonNullable<MarkViewSpec<TValue>['spec']>)
      : undefined;
  const effectiveSpec = spec.spec ?? compSpec;
  const markNode = provide(
    markViewFacet,
    Object.freeze({
      ...(spec.component && !compSpec && { component: spec.component }),
      mark: spec.mark,
      placement: spec.placement === 'text' ? 'custom-text' : 'custom-leaf',
      ...(effectiveSpec && { spec: effectiveSpec }),
    }),
    options
  );
  return effectiveSpec
    ? [
        markNode,
        provide(
          domLeafSpecFacet,
          (marks, leaf, path) => {
            const value = marks[spec.mark];
            return value == null || value === false
              ? {}
              : (effectiveSpec({ leaf, path, value: value as TValue }) ?? {});
          },
          options
        ),
      ]
    : markNode;
}
