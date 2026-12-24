import React, {
  type ComponentType,
  createElement,
  Fragment,
  type ReactNode,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import {
  defineFacet,
  type DOMLeafSpecHint,
  type Editor,
  type Extension,
  type Facet,
  facet,
  isTextNode,
  nodesGet,
  type Path,
  type Precedence,
  provide,
  subscribeEditorViewState,
  type TextNode,
  nodeKey,
} from '../core';
import type { DOMSpec } from '../dom';
import { ContentHole } from './content-hole';
import {
  type MarkHostSnapshot,
  type MarkHostStoreLike,
  type NativeViewFacetCtx,
  VIEW_FACET_KIND,
} from './plate-view-shared';

/** Props passed to a React component mark registered via `markView(...)`. */
export interface MarkViewProps<TValue = unknown> {
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children: ReactNode;
  readonly editor: Editor;
  readonly leaf: TextNode;
  readonly path: Path;
  readonly value: TValue;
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
  >('platejs/react:markView', (entries) => {
    const map = new Map<string, CompiledMarkViewEntry<any>>();
    for (const entry of entries) {
      if (!map.has(entry.mark)) map.set(entry.mark, entry);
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
      const prev = ctx.leaf;
      ctx.leaf = rt.buildLeafSpecFn(editor, entries, () => prev);
      ctx.portals.push(({ editable, editor: ed, markHostStore, readOnly }) =>
        createElement(rt.ReactMarkPortals, {
          editable,
          editor: ed,
          key: 'native-marks',
          markHostStore,
          markViews: entries,
          readOnly,
        })
      );
    },
  });

/** Props for the native `ReactMarkPortals` host mounting React component marks into leaf slots. */
export interface ReactMarkPortalsProps {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly markHostStore?: MarkHostStoreLike;
  readonly markViews?: ReadonlyMap<string, CompiledMarkViewEntry<any>>;
  readonly readOnly: boolean;
}

/** Builds a `DOMSpec['leaf']` function merging pure-DOM `spec` marks and React `component` mark markers. */
export function buildNativeLeafSpecFn(
  editor: Editor,
  entries: ReadonlyMap<string, CompiledMarkViewEntry<any>>,
  getBaseLeaf: () => DOMSpec['leaf'] | undefined
): NonNullable<DOMSpec['leaf']> {
  return (marks, leaf, path) => {
    const base = getBaseLeaf()?.(marks, leaf, path);
    const attrs: Record<string, string | undefined> = { ...base?.attrs };
    const style: Record<string, string | number | undefined> = {
      ...base?.style,
    };
    const classes: string[] = base?.className ? [base.className] : [];
    const tags: Array<NonNullable<DOMLeafSpecHint['tags']>[number]> = base?.tags
      ? [...base.tags]
      : [];
    let placement: 'custom-leaf' | 'custom-text' | undefined = (
      base as { readonly placement?: 'custom-leaf' | 'custom-text' } | undefined
    )?.placement;

    for (const [markKey, entry] of entries) {
      const value = leaf[markKey];
      if (value == null || value === false) continue;
      if (entry.spec) {
        const hint = entry.spec({ leaf, path, value });
        if (hint) {
          if (hint.attrs) Object.assign(attrs, hint.attrs);
          if (hint.style) Object.assign(style, hint.style);
          if (hint.className) classes.push(hint.className);
          if (hint.tags?.length) tags.push(...hint.tags);
        }
      }
      if (entry.component) {
        placement ??= entry.placement;
      }
    }

    const hasAttrs = Object.keys(attrs).length > 0;
    const hasStyle = Object.keys(style).length > 0;
    return {
      ...base,
      ...(hasAttrs ? { attrs } : {}),
      ...(classes.length ? { className: classes.join(' ') } : {}),
      ...(hasStyle ? { style } : {}),
      ...(tags.length ? { tags } : {}),
      ...(placement
        ? {
            placement,
            textKey: nodeKey(editor, leaf),
          }
        : {}),
    };
  };
}

const EMPTY_MARK_SNAPSHOT: MarkHostSnapshot =
  /*#__PURE__*/
  Object.freeze({ hosts: Object.freeze([]), version: -1 });
const GET_SERVER_MARK_SNAPSHOT = () => EMPTY_MARK_SNAPSHOT;

function createFallbackMarkSnapshot(editor: Editor, editable: HTMLElement) {
  let cached: MarkHostSnapshot | undefined;
  return (): MarkHostSnapshot => {
    const version = editor.state.docVersion;
    const hosts = Array.from(
      editable.querySelectorAll<HTMLElement>('[data-editor-dom-sync-reason]')
    ).filter((h) => h.closest('[data-editor]') === editable);
    if (
      !cached ||
      cached.version !== version ||
      cached.hosts.length !== hosts.length ||
      hosts.some((h, i) => h !== cached?.hosts[i])
    ) {
      cached = { hosts, version };
    }
    return cached;
  };
}

/** Native React portal host rendering component-backed `markView(...)` wrappers around live leaf DOM. */
export function ReactMarkPortals({
  editable,
  editor,
  markHostStore,
  markViews: explicitMarkViews,
  readOnly,
}: ReactMarkPortalsProps): React.ReactElement | null {
  const entries = explicitMarkViews ?? facet(editor, markViewFacet);
  const hasComponents = useMemo(() => {
    for (const entry of entries.values()) {
      if (entry.component) return true;
    }
    return false;
  }, [entries]);

  const fallbackSnapshot = useMemo(
    () => (markHostStore ? null : createFallbackMarkSnapshot(editor, editable)),
    [editable, editor, markHostStore]
  );
  const fallbackSubscribe = useCallback(
    (notify: () => void) => {
      const unsubCommit = editor.subscribeCommit((c) => {
        if (c.docChanged || c.sessionSwapped || c.kitChanged) notify();
      });
      const unsubView = subscribeEditorViewState(editor, notify);
      return () => {
        unsubCommit();
        unsubView();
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
      if (!nodeEntry || !isTextNode(nodeEntry[0]) || !key) return null;
      const [leaf, path] = nodeEntry;
      const contentDOM =
        host.querySelector<HTMLElement>('[data-editor-leaf]') ??
        host.querySelector<HTMLElement>('[data-editor-zero-width]') ??
        (host.firstElementChild as HTMLElement | null);
      if (!contentDOM) return null;

      let child: ReactNode = createElement(ContentHole, {
        contentDOM,
        path,
        readOnly,
      });
      let matched = false;
      const authored = Object.fromEntries(
        [...contentDOM.attributes]
          .filter((a) => a.name.startsWith('data-editor-authored-'))
          .map((a) => [a.name, a.value])
      );
      for (const [markKey, markEntry] of entries) {
        if (!markEntry.component) continue;
        const value = leaf[markKey];
        if (value == null || value === false) continue;
        matched = true;
        child = createElement(
          markEntry.component as ComponentType<
            Omit<MarkViewProps<any>, 'children'>
          >,
          {
            attributes: {
              ...authored,
              'data-editor-mark': markKey,
            },
            editor,
            key: markKey,
            leaf,
            path,
            value,
          },
          child
        );
      }
      if (!matched) return null;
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
): Extension {
  if (!spec.mark) {
    throw new Error('markView() requires a non-empty `mark` name.');
  }
  if (!spec.spec && !spec.component) {
    throw new Error(
      `markView("${spec.mark}") requires at least a \`spec\` or a \`component\`.`
    );
  }
  const compiled: CompiledMarkViewEntry<TValue> = Object.freeze({
    ...(spec.component ? { component: spec.component } : {}),
    mark: spec.mark,
    placement: spec.placement === 'text' ? 'custom-text' : 'custom-leaf',
    runtime: NATIVE_MARK_VIEW_RUNTIME,
    ...(spec.spec ? { spec: spec.spec } : {}),
  });
  return provide(markViewFacet, compiled, options);
}
