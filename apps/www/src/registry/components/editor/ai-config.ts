import {
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  type Path,
  type RootKey,
} from 'platejs';
import type {
  EditorVisibilityFilter,
  EditorVisibilityPredicate,
} from 'platejs/ai';
import { AuthoredPlugin } from 'platejs/authored';
import { MarkdownPlugin } from 'platejs/markdown';
import * as React from 'react';

export type AIConfig = Readonly<{
  api: string;
  apiKey: string;
  model: string;
}>;

const DEFAULT_AI_CONFIG: AIConfig = Object.freeze({
  api: '/api/ai/command',
  apiKey: '',
  model: 'google/gemini-2.5-flash',
});

let currentConfig = DEFAULT_AI_CONFIG;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};

/** Reads the AI route, gateway key and model every AI request sends. */
export const getAIConfig = (): AIConfig => currentConfig;

/** Updates the shared AI config and notifies every subscribed component. */
export const setAIConfig = (patch: Partial<AIConfig>) => {
  currentConfig = Object.freeze({ ...currentConfig, ...patch });

  for (const listener of [...listeners]) listener();
};

/** Subscribes a component to the shared AI config. */
export const useAIConfig = (): AIConfig =>
  React.useSyncExternalStore(subscribe, getAIConfig, () => DEFAULT_AI_CONFIG);

/**
 * Which blocks AI may read. Every request serializes document content through
 * it, so a block it hides never reaches the model. Return `false` for a block
 * to keep it and its descendants out of every prompt.
 */
export const aiVisibilityFilter: EditorVisibilityFilter = () => true;

type ResolvedAIFilter = 'allow-all' | EditorVisibilityPredicate;

const aiFilterCache = new WeakMap<
  object,
  WeakMap<
    object,
    Readonly<{ predicate: EditorVisibilityPredicate; revision: string }>
  >
>();

const resolveAIFilter = (
  filter: EditorVisibilityFilter,
  editor?: Editor
): ResolvedAIFilter => {
  if (filter === 'allow-all' || typeof filter === 'function') return filter;
  if (!editor) return () => false;

  const revision = editor.read.revision();
  let perEditor = aiFilterCache.get(filter);
  const cached = perEditor?.get(editor);

  if (cached && cached.revision === revision) return cached.predicate;

  const predicate = filter.forDocument(editor.read.value());

  if (!perEditor) {
    perEditor = new WeakMap();
    aiFilterCache.set(filter, perEditor);
  }
  perEditor.set(editor, { predicate, revision });

  return predicate;
};

const passes = (
  filter: ResolvedAIFilter,
  block: Element,
  path: Path,
  root: RootKey | undefined
) => filter === 'allow-all' || filter({ block, path, root });

/** Whether the element at `path` and every element above it pass the filter. */
export const isAIVisiblePath = (editor: Editor, path: Path): boolean => {
  const root = editor.read.view.root();
  const resolved = resolveAIFilter(aiVisibilityFilter, editor);

  for (let depth = 1; depth <= path.length; depth += 1) {
    const at = path.slice(0, depth);
    const node = editor.read.nodes.get(at)?.[0];

    if (ElementApi.isElement(node) && !passes(resolved, node, at, root)) {
      return false;
    }
  }

  return true;
};

const pruneWithResolvedFilter = (
  resolved: ResolvedAIFilter,
  node: Element,
  path: Path,
  root: RootKey | undefined
): Element | null => {
  if (!passes(resolved, node, path, root)) return null;

  let hadElementChildren = false;
  let hadTextChildren = false;
  const children: Descendant[] = [];

  node.children.forEach((child, index) => {
    if (!ElementApi.isElement(child)) {
      hadTextChildren = true;
      children.push(child);

      return;
    }

    hadElementChildren = true;
    const pruned = pruneWithResolvedFilter(
      resolved,
      child,
      [...path, index],
      root
    );

    if (pruned) children.push(pruned);
  });

  if (children.length === 0 && node.children.length > 0) {
    if (hadElementChildren && !hadTextChildren) return null;

    return { ...node, children: [{ text: '' }] };
  }

  return { ...node, children };
};

/** Copies `node` without the descendants the filter hides, or `null` when it hides `node`. */
export const pruneAIHidden = (
  node: Element,
  path: Path,
  root: RootKey | undefined,
  editor?: Editor
): Element | null =>
  pruneWithResolvedFilter(
    resolveAIFilter(aiVisibilityFilter, editor),
    node,
    path,
    root
  );

/**
 * Serializes the visible part of each entry to Markdown, reading pending
 * suggestions as proposed when the editor reviews changes.
 */
export const serializeAIVisibleMarkdown = (
  editor: Editor,
  entries: Iterable<readonly [Element, Path]>
): string => {
  const markdown = editor.plugin(MarkdownPlugin);

  if (!markdown.installed) return '';

  const root = editor.read.view.root();
  const resolved = resolveAIFilter(aiVisibilityFilter, editor);
  const children: Element[] = [];

  for (const [node, path] of entries) {
    const pruned = isAIVisiblePath(editor, path.slice(0, -1))
      ? pruneWithResolvedFilter(resolved, node, path, root)
      : null;

    if (pruned) children.push(pruned);
  }

  if (children.length === 0) return '';

  const value = editor.read.value();
  let roots: Record<string, Element[]> | undefined;

  if (value.roots) {
    const queue: string[] = [];
    const visited = new Set<string>();
    const collectChildRoots = (items: readonly Descendant[]) => {
      for (const item of items) {
        if (!ElementApi.isElement(item)) continue;

        const { childRoots } = item as { childRoots?: Record<string, unknown> };

        if (childRoots && typeof childRoots === 'object') {
          for (const rootId of Object.values(childRoots)) {
            if (typeof rootId === 'string' && !visited.has(rootId)) {
              visited.add(rootId);
              queue.push(rootId);
            }
          }
        }

        collectChildRoots(item.children);
      }
    };

    collectChildRoots(children);

    while (queue.length > 0) {
      const rootId = queue.shift();

      if (!rootId || !Object.hasOwn(value.roots, rootId)) continue;

      const rootNodes = value.roots[rootId];

      if (!rootNodes) continue;

      const filteredRootNodes: Element[] = [];

      for (let index = 0; index < rootNodes.length; index += 1) {
        const child = rootNodes[index];

        if (!child || !ElementApi.isElement(child)) continue;

        const pruned = pruneWithResolvedFilter(
          resolved,
          child,
          [index],
          rootId
        );

        if (pruned) filteredRootNodes.push(pruned);
      }

      roots ??= {};
      roots[rootId] = filteredRootNodes;
      collectChildRoots(filteredRootNodes);
    }
  }

  const result = markdown.api.serialize({
    document: {
      children,
      ...(value.records && (root === undefined || root === 'main')
        ? { records: value.records }
        : {}),
      ...(roots ? { roots } : {}),
    },
    lossPolicy: 'allow',
    ...(editor.plugin(AuthoredPlugin).installed
      ? { projection: 'proposed' as const }
      : {}),
  });

  return result.ok ? result.data.trim() : '';
};
