import {
  createEditorView,
  type Descendant,
  type Editor,
  EditorLensError,
  type ElementNode,
  type Path,
  isElementNode,
  pathIsAncestor,
  rangeIsExpanded,
  nodesBlocks,
  nodesGet,
  selectionGet,
  selectionNodeEntries,
  textString,
  valueGet,
} from 'platejs';
import type { AIVisibilityLens } from 'platejs/ai';
import { AuthoredPlugin } from 'platejs/authored';
import { MarkdownPlugin, markdownSerialize } from 'platejs/markdown';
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
 * this `EditorLens`, so blocks or descendants it hides never reach the model.
 */
export const aiVisibilityLens: AIVisibilityLens = 'allow-all';

/**
 * Resolve the lens-confined view for `aiVisibilityLens`, or `null` when the
 * active root is hidden by the lens.
 */
export const resolveAIVisibleView = (editor: Editor): Editor | null => {
  if (aiVisibilityLens === 'allow-all') return editor;

  const { root } = editor.state;

  try {
    return createEditorView(editor, {
      lens: aiVisibilityLens,
      ...(root && root !== 'main' ? { root } : {}),
    });
  } catch (error) {
    if (error instanceof EditorLensError && error.code === 'hidden-target') {
      return null;
    }

    throw error;
  }
};

/**
 * Serializes the visible part of each entry to Markdown, reading pending
 * suggestions as proposed when the editor reviews changes.
 */
export const serializeAIVisibleMarkdown = (
  editor: Editor,
  entries: Iterable<readonly [ElementNode, Path]>
): string => {
  const view = resolveAIVisibleView(editor);

  if (!view) return '';

  const markdown = view.plugin(MarkdownPlugin);

  if (!markdown.installed) return '';

  const { root } = view.state;
  const children: ElementNode[] = [];

  for (const [, path] of entries) {
    const visible = nodesGet(view, path);

    if (visible && isElementNode(visible[0])) {
      children.push(visible[0]);
    }
  }

  if (children.length === 0) return '';

  const value = valueGet(view);
  let roots: Record<string, ElementNode[]> | undefined;

  if (value.roots) {
    const queue: string[] = [];
    const visited = new Set<string>();
    const collectChildRoots = (items: readonly Descendant[]) => {
      for (const item of items) {
        if (!isElementNode(item)) continue;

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

      const filteredRootNodes = rootNodes.filter((child) =>
        isElementNode(child)
      );

      roots ??= {};
      roots[rootId] = filteredRootNodes;
      collectChildRoots(filteredRootNodes);
    }
  }

  const result = markdownSerialize(view, {
    document: {
      children,
      ...(value.records && (root === undefined || root === 'main')
        ? { records: value.records }
        : {}),
      ...(roots ? { roots } : {}),
    },
    lossPolicy: 'allow',
    ...(view.plugin(AuthoredPlugin).installed
      ? { projection: 'proposed' as const }
      : {}),
  });

  return result.ok
    ? result.data
        .replaceAll('&#x20;', ' ')
        .replace(/[ \t]+$/gm, '')
        .trim()
    : '';
};

/**
 * What the selection covers, for a question about it: the selected text when
 * it sits inside one block, otherwise the visible Markdown of each block the
 * selection touches, or of the block at the cursor.
 */
export const readAISelectionExcerpt = (
  editor: Editor
): Readonly<{ blockIds: readonly string[]; markdown: string }> => {
  const view = resolveAIVisibleView(editor);

  if (!view) return { blockIds: [], markdown: '' };

  const selection = selectionGet(view);
  const selected = selectionNodeEntries(view).flatMap(([node, path]) =>
    isElementNode(node) ? [[node, path] as const] : []
  );
  const touched =
    selected.length > 0
      ? selected
      : selection
        ? [...nodesBlocks(view, { at: selection, mode: 'highest' })]
        : [];
  // A container and its own child blocks would serialize the same text twice.
  const entries = touched.filter(
    ([, path]) => !touched.some(([, other]) => pathIsAncestor(other, path))
  );
  const blockIds = entries.flatMap(([node]) =>
    typeof node.id === 'string' ? [node.id] : []
  );

  if (
    selected.length === 0 &&
    entries.length === 1 &&
    selection &&
    rangeIsExpanded(selection)
  ) {
    const text = textString(view, selection).trim();

    if (text) return { blockIds, markdown: text };
  }

  return { blockIds, markdown: serializeAIVisibleMarkdown(view, entries) };
};
