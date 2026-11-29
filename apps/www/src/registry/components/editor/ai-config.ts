import {
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  type Path,
  type RootKey,
} from 'platejs';
import type { EditorVisibilityFilter } from 'platejs/ai';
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

const passes = (
  filter: EditorVisibilityFilter,
  block: Element,
  path: Path,
  root: RootKey | undefined
) => filter === 'allow-all' || filter({ block, path, root });

const isBlockVisible = (
  block: Element,
  path: Path,
  root: RootKey | undefined
) => passes(aiVisibilityFilter, block, path, root);

/** Whether the element at `path` and every element above it pass the filter. */
export const isAIVisiblePath = (editor: Editor, path: Path): boolean => {
  const root = editor.read.view.root();

  for (let depth = 1; depth <= path.length; depth += 1) {
    const at = path.slice(0, depth);
    const node = editor.read.nodes.get(at)?.[0];

    if (ElementApi.isElement(node) && !isBlockVisible(node, at, root)) {
      return false;
    }
  }

  return true;
};

/** Copies `node` without the descendants the filter hides, or `null` when it hides `node`. */
export const pruneAIHidden = (
  node: Element,
  path: Path,
  root: RootKey | undefined
): Element | null => {
  if (!isBlockVisible(node, path, root)) return null;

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
    const pruned = pruneAIHidden(child, [...path, index], root);

    if (pruned) children.push(pruned);
  });

  if (children.length === 0 && node.children.length > 0) {
    if (hadElementChildren && !hadTextChildren) return null;

    return { ...node, children: [{ text: '' }] };
  }

  return { ...node, children };
};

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
  const children: Element[] = [];

  for (const [node, path] of entries) {
    const pruned = isAIVisiblePath(editor, path.slice(0, -1))
      ? pruneAIHidden(node, path, root)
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

        const pruned = pruneAIHidden(child, [index], rootId);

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
