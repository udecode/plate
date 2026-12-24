import React, { createElement, Fragment, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import {
  type CompiledPlugins,
  componentFacet,
  type Editor,
  editOnlyFacet,
  injectFacet,
  isTextNode,
  nodeGet,
  nodesGet,
  type Path,
  pathEquals,
  schemaFacet,
  selectionGet,
  type TextNode,
} from '../../../core';
import { editOnly } from '../../../core/edit-only';
import { isObj } from '../../../core/plugin-utils';
import { forEachInjectProp } from '../../../core/render-spec';
import { isValidReactComponent } from '../../../react/plate-view-shared';
import {
  type ReactRenderEntry,
  reactRenderFacet,
} from '../../react/react-facets';
import { ContentDOMHost } from './content-hole';
import { mergeNodeAttrs } from './renderers';

export const getPluginRender = (
  plugins: CompiledPlugins,
  typeOrKey: string
): ReactRenderEntry | undefined =>
  plugins
    .getFacet(reactRenderFacet)
    .find((r) => r.type === typeOrKey || r.pluginKey === typeOrKey);

export function isCodeBoundary(editor: Editor, leaf: TextNode) {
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

interface MarkEntry {
  readonly key: string;
  readonly render?: ReactRenderEntry['render'];
}

const markPlugins =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, readonly MarkEntry[]>();

function reactMarks(plugins: CompiledPlugins): readonly MarkEntry[] {
  let marks = markPlugins.get(plugins);
  if (!marks) {
    const out: MarkEntry[] = [];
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
        out.push({ key, render: getPluginRender(plugins, key)?.render });
      }
    }
    marks = out;
    markPlugins.set(plugins, marks);
  }
  return marks;
}

export const hasReactMarks = (plugins: CompiledPlugins) =>
  reactMarks(plugins).length > 0 ||
  plugins.getFacet(injectFacet).some(({ inject }) => inject.isLeaf === true);

export function readMarkProps(
  editor: Editor,
  leaf: TextNode,
  path: Path,
  readOnly: boolean,
  contentDOM?: HTMLElement
) {
  const text: Record<string, unknown> = { 'data-editor-node': 'text' };
  const attrs: Record<string, unknown> = { 'data-editor-leaf': true };
  let child: React.ReactNode = contentDOM
    ? createElement(ContentDOMHost, { contentDOM })
    : null;
  let authored: Record<string, string> | undefined;
  let placement: 'custom-leaf' | 'custom-text' | undefined;
  const { plugins, schema } = editor.state;
  const editOnlyMap = plugins.getFacet(editOnlyFacet);
  const comps = plugins.getFacet(componentFacet);
  for (const entry of reactMarks(plugins)) {
    const value = leaf[entry.key];
    if (
      value == null ||
      value === false ||
      (readOnly && editOnly(editOnlyMap, entry.key, 'render'))
    ) {
      continue;
    }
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
      }
    }
    const comp = comps.get(entry.key);
    if (isValidReactComponent(comp)) {
      if (
        'domSpec' in comp &&
        typeof comp.domSpec === 'function' &&
        comp.domSpec({ leaf, marks: leaf, path, text: leaf }) != null
      ) {
        continue;
      }
      placement = mark?.placement === 'text' ? 'custom-text' : 'custom-leaf';
      if (!contentDOM) continue;
      authored ??= Object.fromEntries(
        [...contentDOM.attributes]
          .filter((a) => a.name.startsWith('data-editor-authored-'))
          .map((a) => [a.name, a.value])
      );
      const attributes =
        typeof render?.attributes === 'function'
          ? render.attributes({ ...props, attributes: {} })
          : render?.attributes;
      child = createElement(
        comp,
        {
          ...props,
          attributes: { ...attributes, ...authored },
          key: entry.key,
        },
        child
      );
    }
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
        if (typeof value === 'function') attrs[name] = value;
      }
    );
  }
  return { attrs, child, placement, text };
}

function createMarkSnapshot(editor: Editor, editable: HTMLElement) {
  let cached: { hosts: HTMLElement[]; version: number } | undefined;
  return () => {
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

export function ReactMarkPortals({
  editor,
  editable,
  readOnly,
}: {
  editor: Editor;
  editable: HTMLElement;
  readOnly: boolean;
}) {
  const getSnapshot = React.useMemo(
    () => createMarkSnapshot(editor, editable),
    [editor, editable]
  );
  const subscribe = React.useCallback(
    (notify: () => void) =>
      editor.subscribeCommit((c) => {
        if (c.docChanged || c.sessionSwapped) notify();
      }),
    [editor]
  );
  const { hosts } = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return createElement(
    Fragment,
    null,
    ...hosts.map((host) => {
      const key = host.dataset.editorNodeKey;
      const entry = key ? nodesGet(editor, key) : null;
      const contentDOM =
        entry && isTextNode(entry[0])
          ? host.querySelector<HTMLElement>('[data-editor-leaf]')
          : null;
      if (!entry || !isTextNode(entry[0]) || !contentDOM || !key) return null;
      const {
        attrs,
        child: content,
        text,
      } = readMarkProps(editor, entry[0], entry[1], readOnly, contentDOM);
      let child = content;
      for (const props of [attrs, text]) {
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
