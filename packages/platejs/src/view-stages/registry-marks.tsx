import React, { createElement, Fragment, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import {
  type CompiledKit,
  type Editor,
  isTextNode,
  type Path,
  pathEquals,
  type TextNode,
} from '../core';
import { editOnly } from '../core/edit-only';
import { isObj } from '../core/plugin-utils';
import { forEachInjectProp } from '../html/core-html';
import { isValidReactComponent } from '../react/plate-view-shared';
import { ContentDOMHost } from './registry-content';
import { mergeNodeAttrs } from './registry-renderers';

export function getPluginRender(
  entry: CompiledKit['pluginsOrdered'][number] | undefined
):
  | {
      attributes?: unknown;
      mark?: {
        placement?: string;
        textAttributes?: unknown;
        leafAttributes?: unknown;
      };
    }
  | undefined {
  return entry?.options.render ?? entry?.handle.spec.render;
}

export function isCodeBoundary(editor: Editor, leaf: TextNode) {
  const sel = editor.read.selection();
  return Boolean(
    leaf.code &&
    sel?.kind === 'text' &&
    sel.anchor.offset === sel.focus.offset &&
    pathEquals(sel.anchor.path, sel.focus.path) &&
    (sel.anchor.offset === 0 || sel.anchor.offset === leaf.text.length) &&
    editor.read.node(sel.anchor.path, sel.root) === leaf
  );
}

const markPlugins = new WeakMap<CompiledKit, CompiledKit['pluginsOrdered']>();
function reactMarks(kit: CompiledKit) {
  let marks = markPlugins.get(kit);
  if (!marks) {
    marks = kit.pluginsOrdered.filter((entry) => {
      const render = getPluginRender(entry);
      return (
        (isObj(render) && 'mark' in render) ||
        (isValidReactComponent(kit.components?.get(entry.key)) &&
          !!(entry.handle.spec.schema as { mark?: unknown })?.mark)
      );
    });
    markPlugins.set(kit, marks);
  }
  return marks;
}

export function hasReactMarks(kit: CompiledKit) {
  return (
    reactMarks(kit).length > 0 ||
    kit.injects.some(({ inject }) => inject.isLeaf === true)
  );
}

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
  let placement: 'custom-text' | 'custom-leaf' | undefined;
  for (const entry of reactMarks(editor.kit)) {
    const value = leaf[entry.key];
    if (
      value === undefined ||
      value === null ||
      value === false ||
      (readOnly && editOnly(entry, 'render'))
    ) {
      continue;
    }
    const render = getPluginRender(entry);
    const mark = render?.mark;
    const atText = mark?.placement === 'text';
    const props = { editor, leaf, text: leaf, path };
    for (const [target, raw] of [
      [text, mark?.textAttributes],
      [attrs, mark?.leafAttributes],
    ] as const) {
      if (!raw) continue;
      const extra =
        typeof raw === 'function' ? raw({ ...props, attributes: target }) : raw;
      mergeNodeAttrs(target, extra);
      if (Object.values(target).some((v) => typeof v === 'function')) {
        placement = target === text ? 'custom-text' : 'custom-leaf';
      }
    }
    const component = editor.kit.components?.get(entry.key);
    if (isValidReactComponent(component)) {
      // The kit already renders a leaf that supplies its own DOM spec.
      if (
        'domSpec' in component &&
        typeof component.domSpec === 'function' &&
        component.domSpec({ leaf, marks: leaf, path, text: leaf }) != null
      ) {
        continue;
      }
      placement = atText ? 'custom-text' : 'custom-leaf';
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
        component,
        {
          ...props,
          key: entry.key,
          attributes: { ...attributes, ...authored },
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
  return { attrs, text, child, placement };
}

function createMarkSnapshot(editor: Editor, editable: HTMLElement) {
  let cached: { version: number; hosts: HTMLElement[] } | undefined;
  return () => {
    const version = editor.read.docVersion();
    const hosts = Array.from(
      editable.querySelectorAll<HTMLElement>('[data-editor-dom-sync-reason]')
    ).filter((host) => host.closest('[data-editor]') === editable);
    if (
      !cached ||
      cached.version !== version ||
      cached.hosts.length !== hosts.length ||
      hosts.some((host, i) => host !== cached?.hosts[i])
    ) {
      cached = { version, hosts };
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
      editor.subscribeCommit((commit) => {
        if (commit.docChanged || commit.sessionSwapped) notify();
      }),
    [editor]
  );
  const { hosts } = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return createElement(
    Fragment,
    null,
    ...hosts.map((host) => {
      const key = host.dataset.editorNodeKey;
      if (!key) return null;
      const entry = editor.read.nodes.get(key);
      if (!entry || !isTextNode(entry[0])) return null;
      const contentDOM = host.querySelector<HTMLElement>('[data-editor-leaf]');
      if (!contentDOM) return null;
      const {
        attrs,
        text,
        child: content,
      } = readMarkProps(editor, entry[0], entry[1], readOnly, contentDOM);
      let child = content;
      for (const props of [attrs, text]) {
        const handlers = Object.entries(props).filter(
          ([name, value]) =>
            typeof value === 'function' &&
            (/^on[A-Z]/.test(name) || name === 'ref')
        );
        if (handlers.length) {
          child = createElement('span', Object.fromEntries(handlers), child);
        }
      }
      return createPortal(child, host, key);
    })
  );
}
