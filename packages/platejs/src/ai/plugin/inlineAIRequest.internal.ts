import {
  childrenGet,
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  nodeGet,
  nodesBlock,
  nodesBlocks,
  type Path,
  rangeIsExpanded,
  selectionGet,
  selectionNodeEntries,
} from '../../core';
import {
  hasNonWritableAt,
  isLensPathPrunedContainer,
} from './aiDraftRuntime.internal';
import type { AIDraftActionResult, AIDraftMode } from './aiDraftSession';
import {
  type AILockedBlockRef,
  hasEditableAISelection,
  readAISelectionExcerpt,
  resolveAIVisibleView,
  serializeAIEditContext,
  serializeAISelectionMarkdown,
  serializeAIVisibleMarkdown,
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

export { readAISelectionExcerpt };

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
  const view = resolveAIVisibleView(editor, lens);

  if (!view) return [];

  const selection = selectionGet(view);
  const selectedNodes = selectionNodeEntries(view);
  let entries: Array<readonly [ElementNode, Path]>;

  if (selectedNodes.length > 0) {
    entries = selectedNodes.flatMap(([node, path]) =>
      isElementNode(node) ? [[node, path] as const] : []
    );
  } else if (selection && rangeIsExpanded(selection)) {
    const selectedBlocks = [...nodesBlocks(view, { at: selection })];

    entries =
      selectedBlocks.length > 0
        ? selectedBlocks
        : elementEntries(childrenGet(view), []);
  } else {
    entries = elementEntries(childrenGet(view), []);
  }

  const collect = (
    items: ReadonlyArray<readonly [ElementNode, Path]>
  ): InlineAIBlockRef[] =>
    items.flatMap((entry) => {
      const markdown = serializeAIVisibleMarkdown(view, [entry], 'allow-all');

      if (markdown) {
        return [{ markdown, ref: blockRefOf(view, entry[0]) }];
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
            hasNonWritableAt(view, path) ||
            isLensPathPrunedContainer(view, path)
          ) {
            return;
          }

          lockedBlocks.push(cellRef);
          tableCells.push({
            markdown: serializeAIVisibleMarkdown(
              view,
              elementEntries(cell.children, path),
              'allow-all'
            ),
            ref,
          });
        });
      }

      if (
        !view ||
        lockedBlocks.length === 0 ||
        !hasEditableAISelection(view, { tableCells: lockedBlocks })
      ) {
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
      const view = resolveAIVisibleView(editor, lens);
      const block = view ? nodesBlock(view) : undefined;
      const selectionMarkdown = !view
        ? ''
        : isSelecting(view)
          ? serializeAISelectionMarkdown(view, {
              includeSelectionMarkers: true,
            })
          : block
            ? serializeAIVisibleMarkdown(view, [block], 'allow-all')
            : '';
      const markdown = view
        ? serializeAIVisibleMarkdown(
            view,
            elementEntries(childrenGet(view), []),
            'allow-all'
          )
        : '';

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
