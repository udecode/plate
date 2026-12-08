import {
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  type Path,
  PathApi,
  RangeApi,
  type RootKey,
} from 'platejs';
import type {
  EditorVisibilityFilter,
  EditorVisibilityPredicate,
} from 'platejs/ai';
import { AuthoredPlugin } from 'platejs/authored';
import { MarkdownPlugin } from 'platejs/markdown';
import * as React from 'react';

export type AIModelOption = Readonly<{
  adminOnly?: boolean;
  badge?: string;
  description: string;
  /** The AI Gateway slug requests send for this option. */
  gatewayModelId: string;
  id: string;
  label: string;
}>;

export const DEFAULT_AI_MODEL_ID = 'auto';
export const DEFAULT_GATEWAY_MODEL = 'google/gemini-4-hydrogen';
/** The model a server retries on when the selected one is unavailable. */
export const FALLBACK_GATEWAY_MODEL = 'google/gemini-2.5-flash';

/** The models every AI surface offers. `auto` follows `DEFAULT_GATEWAY_MODEL`. */
export const AI_MODEL_CATALOG: readonly AIModelOption[] = [
  {
    description: 'Balances speed, quality, and cost',
    gatewayModelId: DEFAULT_GATEWAY_MODEL,
    id: DEFAULT_AI_MODEL_ID,
    label: 'Auto',
  },
  {
    adminOnly: true,
    badge: 'Frontier',
    description: 'Balanced writing and reasoning',
    gatewayModelId: 'anthropic/claude-sonnet-5.5',
    id: 'anthropic/claude-sonnet-5.5',
    label: 'Claude Sonnet 5.5',
  },
  {
    adminOnly: true,
    badge: 'Reasoning',
    description: 'Deep analysis and long-form edits',
    gatewayModelId: 'anthropic/claude-opus-5.5',
    id: 'anthropic/claude-opus-5.5',
    label: 'Claude Opus 5.5',
  },
  {
    adminOnly: true,
    description: 'Fast structured drafts and edits',
    gatewayModelId: 'openai/gpt-6.2-sol',
    id: 'openai/gpt-6.2-sol',
    label: 'GPT-6.2 Sol',
  },
  {
    adminOnly: true,
    description: 'Strong multimodal and page reasoning',
    gatewayModelId: 'google/gemini-4-neon',
    id: 'google/gemini-4-neon',
    label: 'Gemini 4 Neon',
  },
  {
    description: 'Ultra-fast everyday writing and autocomplete',
    gatewayModelId: 'google/gemini-4-hydrogen',
    id: 'google/gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
  },
];

export const getAvailableAiModels = (options?: {
  isAdmin?: boolean;
}): readonly AIModelOption[] =>
  options?.isAdmin
    ? AI_MODEL_CATALOG
    : AI_MODEL_CATALOG.filter((option) => !option.adminOnly);

export const isAllowedClientAiModel = (
  modelId: string | undefined,
  options?: { isAdmin?: boolean }
): boolean => {
  if (!modelId || modelId === DEFAULT_AI_MODEL_ID) return true;

  return getAvailableAiModels(options).some((option) => option.id === modelId);
};

/** Model ids earlier versions stored, mapped to their current gateway slug. */
const LEGACY_GATEWAY_MODEL_IDS: Readonly<Record<string, string>> = {
  'claude-sonnet': 'anthropic/claude-sonnet-5.5',
  'gemini-2.5-flash': DEFAULT_GATEWAY_MODEL,
  'gpt-5': 'openai/gpt-6.2-sol',
};

const GATEWAY_MODEL_SLUG_RE = /^[a-z0-9._-]+\/[a-z0-9._:-]+$/i;

/**
 * The AI Gateway slug for a stored model id. `auto`, an empty id and anything
 * that is not a `provider/model` slug resolve to `DEFAULT_GATEWAY_MODEL`.
 */
export const resolveAiGatewayModelId = (modelId?: string): string => {
  const id = modelId?.trim();

  if (!id || id === DEFAULT_AI_MODEL_ID) return DEFAULT_GATEWAY_MODEL;

  return (
    LEGACY_GATEWAY_MODEL_IDS[id] ??
    (GATEWAY_MODEL_SLUG_RE.test(id) ? id : DEFAULT_GATEWAY_MODEL)
  );
};

export type AIConfig = Readonly<{
  api: string;
  apiKey: string;
  /** `false` stops ghost-text completions before any request is sent. */
  copilotEnabled?: boolean;
  model: string;
}>;

const DEFAULT_AI_CONFIG: AIConfig = Object.freeze({
  api: '/api/ai/command',
  apiKey: '',
  copilotEnabled: true,
  model: DEFAULT_AI_MODEL_ID,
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

/** What an inline AI surface hands to the workspace chat. */
export type WorkspaceAiHandoffPayload = Readonly<{
  /** The answer the inline question already got. */
  answer?: string;
  blockIds?: readonly string[];
  prompt?: string;
  selectionText?: string;
}>;

export type WorkspaceAiHandoffHandler = (
  payload: WorkspaceAiHandoffPayload
) => void;

const WorkspaceAiHandoffContext =
  React.createContext<WorkspaceAiHandoffHandler | null>(null);

/**
 * Lets the inline AI menu, the floating toolbar and the block menu below it
 * continue a selection in the host's workspace chat. Without it, those
 * actions stay hidden.
 */
export function WorkspaceAiHandoffProvider({
  children,
  onHandoff,
}: {
  children: React.ReactNode;
  onHandoff: WorkspaceAiHandoffHandler | null;
}) {
  return React.createElement(
    WorkspaceAiHandoffContext,
    { value: onHandoff },
    children
  );
}

/** The host's workspace chat handoff, or `null` when none is provided. */
export const useWorkspaceAiHandoff = (): WorkspaceAiHandoffHandler | null =>
  React.use(WorkspaceAiHandoffContext);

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

/**
 * What the selection covers, for a question about it: the selected text when
 * it sits inside one block, otherwise the visible Markdown of each block the
 * selection touches, or of the block at the cursor.
 */
export const readAISelectionExcerpt = (
  editor: Editor
): Readonly<{ blockIds: readonly string[]; markdown: string }> => {
  const selection = editor.read.selection();
  const selected = editor.read.selection
    .nodes()
    .flatMap(([node, path]) =>
      ElementApi.isElement(node) ? [[node, path] as const] : []
    );
  const touched =
    selected.length > 0
      ? selected
      : selection
        ? [...editor.read.nodes.blocks({ at: selection, mode: 'highest' })]
        : [];
  // A container and its own child blocks would serialize the same text twice.
  const entries = touched.filter(
    ([, path]) =>
      !touched.some(([, other]) => PathApi.isAncestor(other, path)) &&
      isAIVisiblePath(editor, path)
  );
  const blockIds = entries.flatMap(([node]) =>
    typeof node.id === 'string' ? [node.id] : []
  );

  if (
    selected.length === 0 &&
    entries.length === 1 &&
    selection &&
    RangeApi.isExpanded(selection)
  ) {
    const text = editor.read.text.string(selection).trim();

    if (text) return { blockIds, markdown: text };
  }

  return { blockIds, markdown: serializeAIVisibleMarkdown(editor, entries) };
};
