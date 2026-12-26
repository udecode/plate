import {
  childrenGet,
  createView,
  type Descendant,
  type Editor,
  EditorMarkdownApiPort,
  type ElementNode,
  hasPlugin,
  isElementNode,
  nodeGet,
  nodesBlock,
  nodesBlocks,
  nodesGet,
  type Path,
  pathIsAncestor,
  rangeIsExpanded,
  selectionGet,
  selectionNodeEntries,
  textString,
  valueGet,
} from '../../core';
import { EditorLensError } from '../../lens';
import { markdownSerialize } from '../../markdown';
import type { AIDraftActionResult, AIDraftMode } from './aiDraftSession';
import {
  type AILockedBlockRef,
  hasEditableAISelection,
  serializeAIEditContext,
  serializeAISelectionMarkdown,
} from './contracts/selection-context';
import {
  type AIContextRecordProvider,
  type AIContextRecordRef,
  type AIVisibilityLens,
  createEditorAgent,
} from './editorAgent';

/** What one inline Ask AI request does with the document. */
export type InlineAIIntent = 'ask' | 'comment' | 'edit' | 'generate' | 'table';

/** Serialized visible block or cell paired with its reference ID. */
export type InlineAIBlockRef = Readonly<{
  markdown: string;
  ref: string;
}>;

/** Context payload built on the client for an inline AI request. */
export type InlineAIRequestContext = Readonly<{
  blocks?: readonly InlineAIBlockRef[];
  intent: InlineAIIntent;
  lockedContext?: string;
  markdown?: string;
  /** The reviewed draft a follow-up prompt refines. */
  previousDraft?: string;
  prompt: string;
  recordRefs?: readonly AIContextRecordRef[];
  selectionMarkdown?: string;
  tableCells?: readonly InlineAIBlockRef[];
}>;

/** Result of building an inline AI request from the current editor state. */
export type InlineAIRequestResult =
  | Readonly<{ error: string; ok: false }>
  | Readonly<{
      ctx: InlineAIRequestContext;
      lockedBlocks?: readonly AILockedBlockRef[];
      mode: AIDraftMode;
      ok: true;
      tableCells?: readonly AILockedBlockRef[];
    }>;

/** Options for building a transport-agnostic inline AI request. */
export type BuildInlineAIRequestOptions = Readonly<{
  canComment?: (editor: Editor) => boolean;
  getSelectedTableCells?: (
    editor: Editor
  ) => ReadonlyArray<readonly [ElementNode, Path]>;
  intent?: InlineAIIntent;
  lens?: AIVisibilityLens;
  previousDraft?: string | null;
  prompt: string;
  recordProviders?: readonly AIContextRecordProvider[];
}>;

const DATABASE_RECORD_PROVIDER: AIContextRecordProvider = {
  extract: ({ blockId, node }) => {
    if (node.type !== 'database') return null;

    const { databaseId } = node as { databaseId?: unknown };

    if (typeof databaseId !== 'string' || databaseId.length === 0) return null;

    const { viewId } = node as { viewId?: unknown };

    return {
      blockId,
      id: databaseId,
      kind: 'database',
      ...(typeof viewId === 'string' && viewId.length > 0
        ? { metadata: { viewId } }
        : {}),
    };
  },
  kind: 'database',
};

const DEFAULT_RECORD_PROVIDERS: readonly AIContextRecordProvider[] = [
  DATABASE_RECORD_PROVIDER,
];

/**
 * Resolve the lens-confined view for `lens`, or `null` when the active root is
 * hidden by the lens.
 */
export const resolveAIVisibleView = (
  editor: Editor,
  lens: AIVisibilityLens = 'allow-all'
): Editor | null => {
  if (lens === 'allow-all') return editor;

  const { root } = editor.state;

  try {
    return createView(editor, {
      lens,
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
  entries: Iterable<readonly [ElementNode, Path]>,
  lens: AIVisibilityLens = 'allow-all'
): string => {
  const view = resolveAIVisibleView(editor, lens);

  if (!view) return '';
  if (!hasPlugin(view, 'markdown') && !view.getPort(EditorMarkdownApiPort)) {
    return '';
  }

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
    ...(hasPlugin(view, 'authored') ? { projection: 'proposed' as const } : {}),
  });

  return result.ok
    ? result.data
        .replaceAll('&#x20;', ' ')
        .replace(/[ \t]+$/gm, '')
        .trim()
    : '';
};

/**
 * Reads the visible selection excerpt for an AI question or handoff: the
 * selected text inside a single block, otherwise visible Markdown for each
 * touched top-level block or the block at the cursor.
 */
export const readAISelectionExcerpt = (
  editor: Editor,
  lens: AIVisibilityLens = 'allow-all'
): Readonly<{ blockIds: readonly string[]; markdown: string }> => {
  const view = resolveAIVisibleView(editor, lens);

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

  return {
    blockIds,
    markdown: serializeAIVisibleMarkdown(view, entries, lens),
  };
};

const elementEntries = (
  nodes: readonly unknown[],
  basePath: Path
): Array<readonly [ElementNode, Path]> => {
  const entries: Array<readonly [ElementNode, Path]> = [];

  nodes.forEach((node, index) => {
    if (isElementNode(node)) entries.push([node, [...basePath, index]]);
  });

  return entries;
};

const isSelecting = (editor: Editor) => {
  const selection = selectionGet(editor);

  return (
    (!!selection && rangeIsExpanded(selection)) ||
    selectionNodeEntries(editor).length > 0
  );
};

const defaultSelectedTableCells = (
  editor: Editor
): ReadonlyArray<readonly [ElementNode, Path]> => {
  const selection = selectionGet(editor);

  if (selection?.kind !== 'grid') return [];

  const root = selection.root ?? editor.state.root;
  const paths: readonly Path[] =
    'paths' in selection &&
    Array.isArray((selection as { readonly paths?: unknown }).paths) &&
    (selection as { readonly paths: readonly Path[] }).paths.length > 0
      ? (selection as { readonly paths: readonly Path[] }).paths
      : (() => {
          const r0 = Math.min(selection.anchorCell[0], selection.focusCell[0]);
          const r1 = Math.max(selection.anchorCell[0], selection.focusCell[0]);
          const c0 = Math.min(selection.anchorCell[1], selection.focusCell[1]);
          const c1 = Math.max(selection.anchorCell[1], selection.focusCell[1]);
          const next: Path[] = [];

          for (let r = r0; r <= r1; r += 1) {
            for (let c = c0; c <= c1; c += 1) {
              next.push([...selection.tablePath, r, c]);
            }
          }

          return next;
        })();

  const cells: Array<readonly [ElementNode, Path]> = [];

  for (const path of paths) {
    const node = nodeGet(editor, path, root);

    if (node && isElementNode(node)) {
      cells.push([node, path]);
    }
  }

  return cells;
};

const blockRefOf = (editor: Editor, node: ElementNode) =>
  typeof node.id === 'string' ? node.id : String(editor.key(node) ?? '');

const collectCommentBlocks = (
  editor: Editor,
  lens: AIVisibilityLens
): InlineAIBlockRef[] => {
  const selection = selectionGet(editor);
  const selectedNodes = selectionNodeEntries(editor);
  let entries: Array<readonly [ElementNode, Path]>;

  if (selectedNodes.length > 0) {
    entries = selectedNodes.flatMap(([node, path]) =>
      isElementNode(node) ? [[node, path] as const] : []
    );
  } else if (selection && rangeIsExpanded(selection)) {
    const selectedBlocks = [...nodesBlocks(editor, { at: selection })];

    entries =
      selectedBlocks.length > 0
        ? selectedBlocks
        : elementEntries(childrenGet(editor), []);
  } else {
    entries = elementEntries(childrenGet(editor), []);
  }

  const collect = (
    items: ReadonlyArray<readonly [ElementNode, Path]>
  ): InlineAIBlockRef[] =>
    items.flatMap((entry) => {
      const markdown = serializeAIVisibleMarkdown(editor, [entry], lens);

      if (markdown) {
        return [{ markdown, ref: blockRefOf(editor, entry[0]) }];
      }

      const childEntries = elementEntries(entry[0].children, entry[1]);

      return childEntries.length > 0 ? collect(childEntries) : [];
    });

  return collect(entries);
};

const resolveInlineAIIntent = (
  editor: Editor,
  requested: InlineAIIntent | undefined,
  getSelectedTableCells: (
    editor: Editor
  ) => ReadonlyArray<readonly [ElementNode, Path]>
): InlineAIIntent => {
  if (
    requested === 'ask' ||
    requested === 'comment' ||
    requested === 'generate'
  ) {
    return requested;
  }
  if (
    hasPlugin(editor, 'authored') &&
    getSelectedTableCells(editor).length > 1
  ) {
    return 'table';
  }
  if (requested === 'edit' || isSelecting(editor)) return 'edit';

  return 'generate';
};

/** Asks the model to rewrite its reviewed draft by a follow-up instruction. */
const refineInlineAIPrompt = (
  instruction: string,
  previousDraft: string
): string =>
  [
    'Refine your previous draft according to this follow-up instruction. Return the complete revised draft only, for the same selection and position.',
    `<follow-up>\n${instruction}\n</follow-up>`,
    `<previous-draft>\n${previousDraft}\n</previous-draft>`,
  ].join('\n\n');

const INLINE_AI_REFUSAL_MESSAGES: Readonly<Record<string, string>> = {
  'authored-not-installed': 'AI suggestions need the suggestion plugin.',
  'block-locked': 'The AI tried to change a locked block.',
  'hidden-content': 'AI cannot edit blocks that contain hidden content.',
  'read-only': 'The editor is read-only.',
  'remote-media-denied':
    'The AI output linked remote media, so it was removed.',
};

/** Formats an AI draft action result into a user-facing error message, or `null` when ok. */
export const describeInlineAIActionResult = (
  result: AIDraftActionResult
): string | null => {
  if (result.status === 'applied' || result.status === 'aborted') return null;
  if (result.status === 'empty') return 'The AI returned nothing to add.';
  if (result.status === 'stale') {
    return 'The document changed while the AI was writing. Try again.';
  }

  const reason =
    typeof result.refusal === 'object' &&
    result.refusal !== null &&
    'reason' in result.refusal &&
    typeof result.refusal.reason === 'string'
      ? result.refusal.reason
      : '';

  return (
    INLINE_AI_REFUSAL_MESSAGES[reason] ?? 'The AI output could not be applied.'
  );
};

/** Extracts a readable error string from an inline AI transport failure. */
export const describeInlineAIError = (error: Error): string => {
  try {
    const parsed: unknown = JSON.parse(error.message);

    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'error' in parsed &&
      typeof parsed.error === 'string'
    ) {
      return parsed.error;
    }
  } catch {
    // Not a JSON error body.
  }

  return error.message || 'The AI request failed.';
};

/**
 * Builds the inline command context on the client from the visible document,
 * so the route never rebuilds an editor.
 */
export const buildInlineAIRequest = (
  editor: Editor,
  options: BuildInlineAIRequestOptions
): InlineAIRequestResult => {
  const lens = options.lens ?? 'allow-all';
  const getSelectedTableCells =
    options.getSelectedTableCells ?? defaultSelectedTableCells;
  const canComment =
    options.canComment ?? ((ed: Editor) => hasPlugin(ed, 'comments'));
  const recordProviders = options.recordProviders ?? DEFAULT_RECORD_PROVIDERS;
  const intent = resolveInlineAIIntent(
    editor,
    options.intent,
    getSelectedTableCells
  );

  const readAgent = createEditorAgent(editor, {
    authorId: 'ai:inline-read',
    lens,
    recordProviders,
  });
  const readResult = readAgent.executeSync('editor_read', { limit: 200 });
  readAgent.dispose();
  const recordRefs =
    readResult.ok && readResult.kind === 'read'
      ? (readResult.recordRefs ?? [])
      : [];
  const withRecordRefs = recordRefs.length > 0 ? { recordRefs } : {};

  let built: InlineAIRequestResult;

  try {
    if (intent === 'comment') {
      if (!canComment(editor)) {
        return { error: 'AI comments need the comments plugin.', ok: false };
      }

      const blocks = collectCommentBlocks(editor, lens);

      if (blocks.length === 0) {
        return { error: 'There is nothing visible to comment on.', ok: false };
      }

      built = {
        ctx: { blocks, intent, prompt: options.prompt, ...withRecordRefs },
        mode: 'detached',
        ok: true,
      };
    } else if (intent === 'table') {
      const view = resolveAIVisibleView(editor, lens);
      const lockedBlocks: AILockedBlockRef[] = [];
      const tableCells: InlineAIBlockRef[] = [];

      if (view) {
        getSelectedTableCells(view).forEach(([cell, path], index) => {
          const ref = `c${index + 1}`;
          const cellRef = { path, ref };

          if (
            !hasEditableAISelection(editor, { lens, tableCells: [cellRef] })
          ) {
            return;
          }

          lockedBlocks.push(cellRef);
          tableCells.push({
            markdown: serializeAIVisibleMarkdown(
              view,
              elementEntries(cell.children, path),
              lens
            ),
            ref,
          });
        });
      }

      if (!hasEditableAISelection(editor, { lens, tableCells: lockedBlocks })) {
        return { error: 'AI cannot edit the selected cells.', ok: false };
      }

      built = {
        ctx: { intent, prompt: options.prompt, tableCells, ...withRecordRefs },
        mode: 'suggestion',
        ok: true,
        tableCells: lockedBlocks,
      };
    } else if (intent === 'edit') {
      if (!hasEditableAISelection(editor, { lens })) {
        return {
          error: 'AI cannot edit this selection: it is locked or hidden.',
          ok: false,
        };
      }

      const edit = serializeAIEditContext(editor, { lens });

      built = {
        ctx: {
          intent,
          ...(edit.lockedContext ? { lockedContext: edit.lockedContext } : {}),
          prompt: options.prompt,
          selectionMarkdown: edit.markdown,
          ...withRecordRefs,
        },
        lockedBlocks: edit.refs,
        // Locked-clause edits align unlocked runs around immutable placeholders
        // inside one reviewable suggestion; ordinary edits preview detached.
        mode: edit.refs.length > 0 ? 'suggestion' : 'detached',
        ok: true,
      };
    } else {
      const block = nodesBlock(editor);
      const selectionMarkdown = isSelecting(editor)
        ? serializeAISelectionMarkdown(editor, {
            includeSelectionMarkers: true,
            lens,
          })
        : block
          ? serializeAIVisibleMarkdown(editor, [block], lens)
          : '';
      const markdown = serializeAIVisibleMarkdown(
        editor,
        elementEntries(childrenGet(editor), []),
        lens
      );

      built = {
        ctx: {
          intent,
          ...(markdown ? { markdown } : {}),
          prompt: options.prompt,
          ...(selectionMarkdown ? { selectionMarkdown } : {}),
          ...withRecordRefs,
        },
        mode: 'detached',
        ok: true,
      };
    }
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : 'Could not read the document.',
      ok: false,
    };
  }

  if (built.ok && options.previousDraft) {
    return {
      ...built,
      ctx: {
        ...built.ctx,
        previousDraft: options.previousDraft,
        prompt: refineInlineAIPrompt(options.prompt, options.previousDraft),
      },
    };
  }

  return built;
};
