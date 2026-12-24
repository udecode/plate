import React, { createElement, Fragment, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import {
  type CompiledKit,
  type Editor,
  isTextNode,
  type Path,
  pathEquals,
  type TextNode,
  nodeGet,
  nodesGet,
  selectionGet,
} from '../../../core';
import { editOnly } from '../../../core/edit-only';
import { isObj } from '../../../core/plugin-utils';
import { forEachInjectProp } from '../../../core/render-spec';
import { isValidReactComponent } from '../../../react/plate-view-shared';
import { ContentDOMHost } from './content-hole';
import { mergeNodeAttrs } from './renderers';

export const getPluginRender = (
  entry: CompiledKit['pluginsOrdered'][number] | undefined
):
  | {
      attributes?: unknown;
      mark?: {
        leafAttributes?: unknown;
        placement?: string;
        textAttributes?: unknown;
      };
    }
  | undefined => entry?.options.render ?? entry?.handle.spec.render;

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

const markPlugins =
  /*#__PURE__*/
  new WeakMap<CompiledKit, CompiledKit['pluginsOrdered']>();

function reactMarks(kit: CompiledKit) {
  let marks = markPlugins.get(kit);
  if (!marks) {
    marks = kit.pluginsOrdered.filter((entry) => {
      const render = getPluginRender(entry);
      return (
        (isObj(render) && 'mark' in render) ||
        (isValidReactComponent(kit.components?.get(entry.key)) &&
          Boolean((entry.handle.spec.schema as { mark?: unknown })?.mark))
      );
    });
    markPlugins.set(kit, marks);
  }
  return marks;
}

export const hasReactMarks = (kit: CompiledKit) =>
  reactMarks(kit).length > 0 ||
  kit.injects.some(({ inject }) => inject.isLeaf === true);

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
  for (const entry of reactMarks(editor.kit)) {
    const value = leaf[entry.key];
    if (
      value == null ||
      value === false ||
      (readOnly && editOnly(entry, 'render'))
    ) {
      continue;
    }
    const render = getPluginRender(entry);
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
    const comp = editor.kit.components?.get(entry.key);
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
      editor.kit,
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
