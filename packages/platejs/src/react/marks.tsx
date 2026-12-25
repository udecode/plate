import React, {
  type ComponentType,
  createElement,
  Fragment,
  type ReactNode,
  useCallback,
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
  facet,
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
  subscribeEditorViewState,
  type TextNode,
} from '../core';
import { editOnly as isEditOnly } from '../core/edit-only';
import { isObj } from '../core/plugin-utils';
import { forEachInjectProp } from '../core/render-spec';
import type { DOMSpec } from '../dom';
import { ContentHole } from './content-hole';
import {
  EMPTY_MARK_HOSTS,
  isValidReactComponent,
  type MarkHostSnapshot,
  type MarkHostStoreLike,
  type NativeViewFacetCtx,
  normalizeRoot,
  sameMarkHostSnap,
  toLeafSpecHint,
  VIEW_FACET_KIND,
} from './plate-view-shared';
import { type ReactRenderEntry, reactRenderFacet } from './react-facets';
import { findLeafDom, mergeNodeAttrs, readRenderAttrs } from './widget-map';

/** Props passed to a React component mark registered via `markView(...)`. */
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

/** Declarative mark view contract supporting zero-fiber pure-DOM `spec` marks or React `component` portals. */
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

interface MarkViewRuntime {
  readonly ReactMarkPortals: ComponentType<ReactMarkPortalsProps>;
  readonly buildLeafSpecFn: (
    editor: Editor,
    entries: ReadonlyMap<string, CompiledMarkViewEntry<any>>,
    getBaseLeaf: () => DOMSpec['leaf'] | undefined
  ) => NonNullable<DOMSpec['leaf']>;
}

/** Compiled mark view entry stored inside `markViewFacet`. */
export interface CompiledMarkViewEntry<TValue = unknown> {
  readonly component?: ComponentType<MarkViewProps<TValue>>;
  readonly mark: string;
  readonly placement: 'custom-leaf' | 'custom-text';
  readonly runtime: MarkViewRuntime;
  readonly spec?: MarkViewSpec<TValue>['spec'];
}

const baseMarkViewFacet =
  /*#__PURE__*/
  defineFacet<
    CompiledMarkViewEntry<any>,
    ReadonlyMap<string, CompiledMarkViewEntry<any>>
  >(MARK_VIEW_FACET_NAME, (entries) => {
    const map = new Map<string, CompiledMarkViewEntry<any>>();
    for (const entry of entries) {
      map.set(entry.mark, entry);
    }
    return map;
  });

/** AX-W3 facet collecting `markView(...)` declarations keyed by mark name. */
export const markViewFacet: Facet<
  CompiledMarkViewEntry<any>,
  ReadonlyMap<string, CompiledMarkViewEntry<any>>
> =
  /*#__PURE__*/
  Object.freeze({
    ...baseMarkViewFacet,
    [VIEW_FACET_KIND]: (
      entries: ReadonlyMap<string, CompiledMarkViewEntry<any>>,
      ctx: NativeViewFacetCtx,
      editor: Editor
    ) => {
      const rt = entries.values().next().value?.runtime;
      if (!rt) return;
      let hasComp = false;
      for (const entry of entries.values()) {
        if (entry.component) {
          hasComp = true;
          break;
        }
      }
      const needsLeaf = hasComp || hasReactMarks(editor.state.plugins);
      if (needsLeaf) {
        const prev = ctx.leaf;
        ctx.leaf = rt.buildLeafSpecFn(editor, entries, () => prev);
      }
      if (needsLeaf || hasPlugin(editor, 'code')) {
        ctx.portals.push(
          ({ editable, editor: ed, markHostStore, readOnly, root }) =>
            createElement(rt.ReactMarkPortals, {
              editable,
              editor: ed,
              key: 'native-marks',
              markHostStore,
              markViews: entries,
              readOnly,
              root,
            })
        );
      }
    },
  });

/** Props for the native `ReactMarkPortals` host mounting React component marks into leaf slots. */
export interface ReactMarkPortalsProps {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly markHostStore?: MarkHostStoreLike;
  readonly markViews?: ReadonlyMap<string, CompiledMarkViewEntry<any>>;
  readonly readOnly: boolean;
  readonly root?: string;
}

interface LegacyMarkEntry {
  readonly key: string;
  readonly render?: ReactRenderEntry['render'];
}

const LEGACY_MARKS_CACHE =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, readonly LegacyMarkEntry[]>();

function collectRenderMarks(
  plugins: CompiledPlugins
): readonly LegacyMarkEntry[] {
  let marks = LEGACY_MARKS_CACHE.get(plugins);
  if (!marks) {
    const out: LegacyMarkEntry[] = [];
    const seen = new Set<string>();
    const renders = plugins.getFacet(reactRenderFacet);
    const comps = plugins.getFacet(componentFacet);
    const markKeys = new Set<string>();
    for (const s of plugins.getFacet(schemaFacet)) {
      if (s.kind === 'mark') markKeys.add(s.key);
      else if (s.kind === 'raw' && isObj(s.schema) && isObj(s.schema.mark)) {
        const mk =
          (s.schema as { mark: { key?: string } }).mark.key ?? s.pluginKey;
        if (mk) markKeys.add(mk);
      }
    }
    for (const r of renders) {
      if (isObj(r.render) && 'mark' in r.render) {
        seen.add(r.pluginKey);
        out.push({ key: r.pluginKey, render: r.render });
      }
    }
    for (const key of markKeys) {
      if (seen.has(key)) continue;
      if (isValidReactComponent(comps.get(key))) {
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
  }
  return marks;
}

/** Reports whether the active plugin set contributes React mark portals or leaf injects. */
export const hasReactMarks = (plugins: CompiledPlugins): boolean =>
  collectRenderMarks(plugins).length > 0 ||
  plugins.getFacet(injectFacet).some(({ inject }) => inject.isLeaf === true);

/** Checks whether a collapsed caret sits at the boundary of an inline code leaf. */
function isCodeBoundary(editor: Editor, leaf: TextNode): boolean {
  const sel = selectionGet(editor);
  return Boolean(
    leaf.code &&
    sel?.kind === 'text' &&
    sel.anchor.offset === sel.focus.offset &&
    pathEquals(sel.anchor.path, sel.focus.path) &&
    (sel.anchor.offset === 0 || sel.anchor.offset === leaf.text.length) &&
    nodeGet(editor, sel.anchor.path, sel.root) === leaf
  );
}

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
    ? createElement(ContentHole, { contentDOM, path, readOnly })
    : null;
  let authored: Record<string, string> | undefined;
  let placement: 'custom-leaf' | 'custom-text' | undefined;
  let matchedComponent = false;
  const { plugins, schema } = editor.state;
  const editOnlyMap = plugins.getFacet(editOnlyFacet);
  const comps = plugins.getFacet(componentFacet);
  const readAuthored = () =>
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
    !(readOnly && isEditOnly(editOnlyMap, k, 'render'));
  const hasCompDomSpec = (c: ComponentType<any>) =>
    'domSpec' in c &&
    typeof c.domSpec === 'function' &&
    c.domSpec({ leaf, marks: leaf, path, text: leaf }) != null;
  const handledMarkKeys = new Set<string>();

  for (const [markKey, markEntry] of entries) {
    if (!isActive(markKey)) continue;
    const overrideRaw = comps.get(markKey);
    const activeComp =
      isValidReactComponent(overrideRaw) && !hasCompDomSpec(overrideRaw)
        ? overrideRaw
        : markEntry.component;
    if (!activeComp) continue;
    handledMarkKeys.add(markKey);
    placement ??= markEntry.placement;
    matchedComponent = true;
    if (!contentDOM) continue;
    const renderAttrs: Record<string, unknown> = {};
    readRenderAttrs(
      plugins,
      markKey,
      { editor, leaf, path, text: leaf },
      renderAttrs,
      readOnly
    );
    child = createElement(
      activeComp as ComponentType<Omit<MarkViewProps<any>, 'children'>>,
      {
        attributes: { ...readAuthored(), ...renderAttrs },
        editor,
        key: markKey,
        leaf,
        path,
        text: leaf,
        value: leaf[markKey],
      },
      child
    );
  }

  for (const entry of collectRenderMarks(plugins)) {
    if (!isActive(entry.key)) continue;
    const { render } = entry;
    const mark = render?.mark;
    const props = { editor, leaf, path, text: leaf };
    for (const [target, raw] of [
      [text, mark?.textAttributes],
      [attrs, mark?.leafAttributes],
    ] as const) {
      if (!raw) continue;
      mergeNodeAttrs(
        target,
        typeof raw === 'function' ? raw({ ...props, attributes: target }) : raw
      );
      if (Object.values(target).some((v) => typeof v === 'function')) {
        placement = target === text ? 'custom-text' : 'custom-leaf';
        matchedComponent = true;
      }
    }
    if (handledMarkKeys.has(entry.key)) continue;
    const comp = comps.get(entry.key);
    if (!isValidReactComponent(comp) || hasCompDomSpec(comp)) continue;
    placement = mark?.placement === 'text' ? 'custom-text' : 'custom-leaf';
    matchedComponent = true;
    if (!contentDOM) continue;
    const attributes =
      typeof render?.attributes === 'function'
        ? render.attributes({ ...props, attributes: {} })
        : render?.attributes;
    child = createElement(
      comp,
      {
        ...props,
        attributes: {
          ...(isObj(attributes) ? attributes : {}),
          ...readAuthored(),
        },
        key: entry.key,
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
          matchedComponent = true;
        }
      }
    );
  }
  return { attrs, child, matchedComponent, placement, text };
}

/** Builds a `DOMSpec['leaf']` function marking leaves that need React mark portals or mark attributes. */
export function buildNativeLeafSpecFn(
  editor: Editor,
  entriesOrGetBase:
    | ReadonlyMap<string, CompiledMarkViewEntry<any>>
    | (() => DOMSpec['leaf'] | undefined),
  maybeGetBase?: () => DOMSpec['leaf'] | undefined
): NonNullable<DOMSpec['leaf']> {
  const getBaseLeaf =
    typeof entriesOrGetBase === 'function' ? entriesOrGetBase : maybeGetBase;
  const explicitEntries =
    typeof entriesOrGetBase === 'function' ? undefined : entriesOrGetBase;
  return (marks, leaf, path) => {
    const base = getBaseLeaf?.()?.(marks, leaf, path);
    let hasMarkKey = false;
    for (const k in leaf) {
      if (k !== 'text' && leaf[k] != null && leaf[k] !== false) {
        hasMarkKey = true;
        break;
      }
    }
    if (!hasMarkKey) return base ?? {};
    const entries = explicitEntries ?? facet(editor, markViewFacet);
    const evaluated = evaluateMarkLeaf(
      editor,
      entries,
      leaf,
      path,
      editor.state.readOnly
    );
    const mark = toLeafSpecHint(evaluated.attrs);
    const textHost = toLeafSpecHint(evaluated.text);
    const placement =
      evaluated.placement ??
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
    if (!placement && !attrs && !style && !className && !hasTextHost) {
      return base ?? {};
    }
    return {
      ...base,
      ...(attrs ? { attrs } : {}),
      ...(style ? { style } : {}),
      ...(className ? { className } : {}),
      ...(placement ? { placement } : {}),
      ...(hasTextHost ? { textHost } : {}),
      textKey: nodeKey(editor, leaf),
    };
  };
}

const GET_SERVER_MARK_SNAPSHOT = () => EMPTY_MARK_HOSTS;

function createFallbackMarkSnapshot(editor: Editor, editable: HTMLElement) {
  let cached: MarkHostSnapshot = EMPTY_MARK_HOSTS;
  return (): MarkHostSnapshot => {
    const version = editor.state.docVersion;
    const hosts = Array.from(
      editable.querySelectorAll<HTMLElement>('[data-editor-dom-sync-reason]')
    ).filter((h) => h.closest('[data-editor]') === editable);
    if (!sameMarkHostSnap(cached, hosts, version)) cached = { hosts, version };
    return cached;
  };
}

/** Sole React portal host rendering `markView(...)` and legacy mark wrappers around live leaf DOM. */
export function ReactMarkPortals({
  editable,
  editor,
  markHostStore,
  markViews: explicitMarkViews,
  readOnly,
  root,
}: ReactMarkPortalsProps): React.ReactElement | null {
  useEffect(() => {
    let boundaries: HTMLElement[] = [];
    const clearBoundaries = () => {
      for (const boundary of boundaries) boundary.remove();
      boundaries = [];
    };
    const syncCodeBoundaries = () => {
      clearBoundaries();
      const sel = selectionGet(editor);
      if (
        sel?.kind !== 'text' ||
        normalizeRoot(sel.root) !== normalizeRoot(root)
      ) {
        return;
      }
      const leaf = nodeGet(editor, sel.anchor.path, root);
      if (!leaf || !isTextNode(leaf) || !isCodeBoundary(editor, leaf)) {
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
    if (hasPlugin(editor, 'code')) syncCodeBoundaries();
    const unsub = editor.subscribeCommit((c) => {
      if (
        (c.selectionChanged ||
          c.docChanged ||
          c.sessionSwapped ||
          c.kitChanged) &&
        (boundaries.length || hasPlugin(editor, 'code'))
      ) {
        syncCodeBoundaries();
      }
    });
    return () => {
      unsub();
      clearBoundaries();
    };
  }, [editable, editor, root]);

  const entries = explicitMarkViews ?? facet(editor, markViewFacet);
  const hasComponents = useMemo(
    () =>
      [...entries.values()].some((e) => Boolean(e.component)) ||
      hasReactMarks(editor.state.plugins),
    [editor.state.plugins, entries]
  );

  const fallbackSnapshot = useMemo(
    () => (markHostStore ? null : createFallbackMarkSnapshot(editor, editable)),
    [editable, editor, markHostStore]
  );
  const fallbackSubscribe = useCallback(
    (notify: () => void) => {
      const u1 = editor.subscribeCommit((c) => {
        if (c.docChanged || c.sessionSwapped || c.kitChanged) notify();
      });
      const u2 = subscribeEditorViewState(editor, notify);
      return () => {
        u1();
        u2();
      };
    },
    [editor]
  );
  const { hosts } = useSyncExternalStore(
    markHostStore ? markHostStore.subscribe : fallbackSubscribe,
    markHostStore
      ? markHostStore.getSnapshot
      : (fallbackSnapshot ?? GET_SERVER_MARK_SNAPSHOT),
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
      const evaluated = evaluateMarkLeaf(
        editor,
        entries,
        nodeEntry[0],
        nodeEntry[1],
        readOnly,
        contentDOM
      );
      if (!evaluated.matchedComponent) return null;
      let { child } = evaluated;
      for (const props of [evaluated.attrs, evaluated.text]) {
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

const NATIVE_MARK_VIEW_RUNTIME: MarkViewRuntime = {
  ReactMarkPortals,
  buildLeafSpecFn: buildNativeLeafSpecFn,
};

/**
 * Declares a native mark view extension via `markViewFacet`.
 * Pure-DOM `spec` marks render directly via the DOM reconciler with 0 React fibers;
 * `component` marks render keyed portals via `ReactMarkPortals`.
 */
export function markView<TValue = unknown>(
  spec: MarkViewSpec<TValue>,
  options?: { readonly precedence?: Precedence }
): Plugin {
  if (!spec.mark) {
    throw new Error('markView() requires a non-empty `mark` name.');
  }
  if (!spec.spec && !spec.component) {
    throw new Error(
      `markView("${spec.mark}") requires at least a \`spec\` or a \`component\`.`
    );
  }
  const rawDomSpec = (spec.component as { readonly domSpec?: unknown })
    ?.domSpec;
  const compSpec =
    !spec.spec && typeof rawDomSpec === 'function'
      ? (rawDomSpec as NonNullable<MarkViewSpec<TValue>['spec']>)
      : undefined;
  const effectiveSpec = spec.spec ?? compSpec;
  const compiled: CompiledMarkViewEntry<TValue> = Object.freeze({
    ...(spec.component && !compSpec && { component: spec.component }),
    mark: spec.mark,
    placement: spec.placement === 'text' ? 'custom-text' : 'custom-leaf',
    runtime: NATIVE_MARK_VIEW_RUNTIME,
    ...(effectiveSpec && { spec: effectiveSpec }),
  });
  const markNode = provide(markViewFacet, compiled, options);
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
