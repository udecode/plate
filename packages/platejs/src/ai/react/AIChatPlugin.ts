import type { ChatRequestOptions, ChatStatus, UIMessage } from 'ai';
import cloneDeep from 'lodash/cloneDeep.js';
import isEqual from 'lodash/isEqual.js';

import { type AuthoredResult, AuthoredPlugin } from '../../authored';
import {
  BaseParagraphPlugin,
  ContentSlice,
  type Anchor,
  type DefinitionOf,
  type Descendant,
  type EditorNodesOptions,
  type EditorUpdateTransaction,
  type Element,
  ElementApi,
  type Node,
  NodeApi,
  type NodeEntry,
  type NodeKey,
  type NodeSelectionMode,
  PLUGINS,
  type Path,
  PathApi,
  type PluginReadState,
  PointApi,
  type Range,
  RangeApi,
  SelectionApi,
  TextApi,
  type Value,
  defineEffect,
  editorCommands,
  HistoryPlugin,
} from '../../core';
import {
  canPlaceBlocksAtPath,
  getCompiledEditorSchema,
  getEditorAuthoredDocumentCapability,
  hasNonWritableAt,
  placeElementAt,
  projectEditorView,
  subscribeEditorRefusals,
} from '../../facade';
import { isListItem } from '../../features/list/lib/listIndex.internal';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
} from '../../features/table';
import { getCompiledPlatePlugin } from '../../internal/plugin/compilePlateModel';
import { resolveInsertionAnchor } from '../../internal/plugin/insertionAnchor';
import { isInputRuleVetoed } from '../../lib/plugins/input-rules/inputRuleVeto.internal';
import {
  type MarkdownEditorSerializeOptions,
  type MarkdownStream,
  MarkdownPlugin,
} from '../../markdown';
import { type Editor, definePlugin } from '../../react/core';
import type {
  AIChatRequestContext,
  AIChatRequestNodeRef,
  AIToolName,
} from '../lib/AIChatRequestContext';
import {
  captureTextRange,
  extractCopiedBlockProps,
  fillEmptyListItem,
  formatAIOutput,
  landAIOutput,
  suggestionBlocks,
  textEdits,
  wholeTextBlocks,
  withoutText,
} from '../lib/aiOutputLanding.internal';
import { findQuotedSpan } from '../lib/findQuotedSpan.internal';
import { LOCKED_BLOCK_PLACEHOLDER_TAG } from '../lib/lockedContext';
import {
  isAIPathNonWritable,
  resolveAISelectedBlocks,
} from '../lib/lockedContext.internal';

const HEX = Array.from({ length: 256 }, (_, byte) =>
  byte.toString(16).padStart(2, '0')
);

const createRequestId = (): string => {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);

  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  return `${HEX[bytes[0]]}${HEX[bytes[1]]}${HEX[bytes[2]]}${HEX[bytes[3]]}-${HEX[bytes[4]]}${HEX[bytes[5]]}-${HEX[bytes[6]]}${HEX[bytes[7]]}-${HEX[bytes[8]]}${HEX[bytes[9]]}-${HEX[bytes[10]]}${HEX[bytes[11]]}${HEX[bytes[12]]}${HEX[bytes[13]]}${HEX[bytes[14]]}${HEX[bytes[15]]}`;
};

export type AIMode = 'chat' | 'insert';

type TComment = {
  blockRef: string;
  comment: string;
  content: string;
};

export type AIChatAdapter = {
  clear: () => void;
  error?: Error;
  messages: UIMessage[];
  regenerate: (options?: ChatRequestOptions) => Promise<void>;
  sendMessage: (text: string, options?: ChatRequestOptions) => Promise<void>;
  status: ChatStatus;
  stop: () => Promise<void> | void;
};

export type EditorPromptParams = {
  editor: Editor;
  /** Whether the current selection contains exact selected nodes. */
  isNodeSelecting: boolean;
  /** Whether the representative selection range is expanded. */
  isSelecting: boolean;
};

export type EditorPrompt =
  | ((params: EditorPromptParams) => string)
  | {
      default: string;
      nodeSelecting?: string;
      selecting?: string;
    }
  | string;

export type TableCellUpdate = {
  content: string;
  ref: string;
};

export type AIChatNodeSnapshot = {
  isSelectionAnchor?: true;
  isSelectionFocus?: true;
  node: Element;
  nodeKey: NodeKey;
};

export type AIChatPluginState = {
  _blockKey: NodeKey | null;
  _blockRefs: Record<string, Readonly<{ key: NodeKey }>>;
  _changeId: string | null;
  _lockedBlockRefs: Record<string, Readonly<{ key: NodeKey }>>;
  _requestId: string | null;
  _tableCellRefs: Record<string, Readonly<{ key: NodeKey }>>;
  /**
   * Author of every document write the AI makes, such as `'ai'`: its
   * suggestions, the output it inserts or replaces, and its withdrawals and
   * acceptances of its own suggestions, so reviewers see them under its name.
   * `null`, the default, writes them as the editor's user.
   */
  authorId: string | null;
  chat: AIChatAdapter | null;
  chatNodeMode: NodeSelectionMode | null;
  chatNodes: AIChatNodeSnapshot[];
  chatSelection: Range | null;
  mode: AIMode;
  open: boolean;
  previewValue: Value;
  /** Refusal message when an AI write was blocked by a non-writable target. */
  refusalMessage: string | null;
  streaming: boolean;
  toolName: AIToolName;
  /** Text that opens AI Space, or a pattern tested against the typed text. */
  trigger: readonly string[] | RegExp | string;
  triggerPreviousCharPattern: RegExp;
  /** Return false to keep a typed trigger as plain text. */
  triggerQuery: ((editor: Editor) => boolean) | null;
};

type MarkdownType = 'block' | 'editor' | 'nodeSelection' | 'tableCellWithRef';

// Names the empty block AI Space opens in by its key: the typing that opens it
// may decide on a document whose positions differ from the stored one, and the
// key names the same block in both.
const aiChatShowEffect = defineEffect<NodeKey>({
  history: 'skip',
  key: 'ai.chat.show',
});
const aiChatCommandEditors = new WeakMap<object, Editor>();
export const getAIChatCommandEditor = (editor: Editor) =>
  aiChatCommandEditors.get(editor) ?? editor;
const withoutReviewMarks = <N extends Descendant>(node: N): N => {
  const { authored: _marks, ...plain } = node as N & { authored?: unknown };

  return (
    ElementApi.isElement(plain)
      ? { ...plain, children: plain.children.map(withoutReviewMarks) }
      : plain
  ) as N;
};
const plateDependencies = [MarkdownPlugin] as const;
const dependencies = [
  ...plateDependencies,
  AuthoredPlugin,
  HistoryPlugin,
] as const;

type AIChatPluginReadState = PluginReadState<
  DefinitionOf<(typeof plateDependencies)[number]>
>;
type AIChatInsertState = Pick<AIChatPluginReadState, 'nodes' | 'selection'>;
type AIChatPromptState = Pick<AIChatPluginReadState, 'selection'>;
type AIActionEditor = Editor<Value, readonly [typeof HistoryPlugin]>;
type AIActionTransaction = EditorUpdateTransaction<
  Value,
  readonly [typeof HistoryPlugin]
>;
/**
 * What a suggestion rewrites, fixed by its first chunk: whole source blocks
 * with their Markdown round trip, or a range inside one block.
 */
type AISuggestionTarget =
  | Readonly<{
      kind: 'blocks';
      paths: Path[];
      range: Range;
      roundTrip: readonly Element[] | null;
      source: readonly Element[];
    }>
  | Readonly<{ kind: 'text'; range: Range }>;

const initialState: AIChatPluginState = {
  _blockKey: null,
  _blockRefs: {},

  _changeId: null,
  _lockedBlockRefs: {},
  _requestId: null,

  _tableCellRefs: {},
  authorId: null,
  chat: null,
  chatNodeMode: null,
  chatNodes: [],
  chatSelection: null,
  mode: 'insert',
  open: false,
  previewValue: [],
  refusalMessage: null,
  streaming: false,
  toolName: null,
  trigger: ' ',
  triggerQuery: null,
  triggerPreviousCharPattern: /^\s?$/,
};

export const AIChatPlugin = definePlugin(PLUGINS.aiChat, {
  dependencies,
  initialState,
}).extend((context) => {
  const { editor } = context;
  let previewAnchor: Anchor<Range> | null = null;
  let previewOwner: Readonly<{
    final: boolean;
    requestId: string | null;
  }> | null = null;
  let previewStream:
    | Readonly<{
        editor: Editor;
        nodes: readonly Descendant[];
        stored: Value;
        stream: MarkdownStream;
      }>
    | undefined;
  const resetPreviewStream = () => {
    previewStream?.stream.reset();
    previewStream = undefined;
  };
  // The stored blocks a draft chunk left, so the next chunk can tell whether
  // anyone wrote since.
  let suggestion: Readonly<{
    children: readonly unknown[];
    response: Element[];
  }> | null = null;
  let suggestionTarget: AISuggestionTarget | null = null;
  const tableDraft = new Map<NodeKey, { children: Value }>();
  const captureSelection = (commandEditor: Editor, selection: Range | null) => {
    previewAnchor?.release();
    previewAnchor = selection
      ? commandEditor.anchor(selection, {
          association: 'inward',
          deletion: 'drop',
        })
      : null;
  };
  const captureTarget = (commandEditor: Editor, target?: Range) => {
    const viewSelection = target ? null : commandEditor.read.selection();
    const current = target ?? viewSelection ?? editor.read.selection();
    const viewNodes = target ? [] : commandEditor.read.selection.nodes();
    const nodeSource = viewNodes.length ? commandEditor : editor;
    const selectedNodes = target ? [] : nodeSource.read.selection.nodes();
    const isNodeSelecting = selectedNodes.length > 0;
    const root = current
      ? SelectionApi.root(current)
      : commandEditor.read.view.root();
    const captureEditor = projectEditorView(
      commandEditor,
      root ? { root } : {}
    );
    const selection =
      current && !isNodeSelecting
        ? captureEditor.read((state) => captureTextRange(state, current))
        : current;

    if (
      viewSelection &&
      selection &&
      !RangeApi.equals(selection, viewSelection)
    ) {
      commandEditor.update.selection.set(selection);
    }
    const blocks = isNodeSelecting
      ? selectedNodes
      : selection
        ? resolveAISelectedBlocks(captureEditor, selection).entries
        : captureEditor.read.nodes.blocks();
    const isEndpoint = (path: Path, endpoint: Path | undefined) =>
      isNodeSelecting &&
      !!endpoint &&
      (PathApi.equals(path, endpoint) || PathApi.isAncestor(path, endpoint));

    captureSelection(captureEditor, selection);
    context.store.set({
      chatNodeMode: isNodeSelecting
        ? nodeSource.read.selection.nodeMode()
        : null,
      chatSelection: isNodeSelecting ? null : selection,
      chatNodes: blocks.flatMap(([node, path]) =>
        ElementApi.isElement(node)
          ? [
              {
                node,
                nodeKey: commandEditor.key(node),
                ...(isEndpoint(path, selection?.anchor.path)
                  ? { isSelectionAnchor: true as const }
                  : {}),
                ...(isEndpoint(path, selection?.focus.path)
                  ? { isSelectionFocus: true as const }
                  : {}),
              },
            ]
          : []
      ),
    });
  };
  const prepareTargetRestore = (commandEditor: Editor) => {
    const { chatNodeMode, chatNodes, chatSelection } = context.store.get();
    const actionEditor = getActionEditor(commandEditor);
    if (!actionEditor) return null;
    if (!chatSelection && chatNodes.length > 0) {
      const anchor = chatNodes.find((node) => node.isSelectionAnchor);
      const focus = chatNodes.find((node) => node.isSelectionFocus);
      const entries = chatNodes.flatMap(({ nodeKey }) => {
        const entry = actionEditor.read.nodes.get(nodeKey, {
          match: ElementApi.isElement,
        });
        return entry ? [entry] : [];
      });
      if (!anchor || !focus || entries.length !== chatNodes.length) {
        return null;
      }
      const target = entries[0]?.[0];
      const { schema } = actionEditor.read;
      const mode =
        chatNodeMode === 'object' &&
        target &&
        !schema.isVoid(target) &&
        schema.isSelectable(target) &&
        (schema.isObject(target) || schema.isAtom(target))
          ? 'object'
          : 'block';
      return () =>
        actionEditor.update.selection.setNodes(
          entries.map(([node]) => node),
          { anchor: anchor.nodeKey, focus: focus.nodeKey, mode }
        );
    }
    const selection = previewAnchor?.resolve();
    if (!selection) return null;
    return () => actionEditor.update.selection.set(selection);
  };
  // The anchor follows edits made since the request; the stored range does
  // not. Null when those edits deleted the whole selection.
  const resolveChatSelection = () => {
    const stored = context.store.get('chatSelection');

    return stored && previewAnchor ? previewAnchor.resolve() : stored;
  };
  const restoreTarget = (commandEditor: Editor) => {
    const restore = prepareTargetRestore(commandEditor);
    restore?.();
    return !!restore;
  };
  const resolveTargetRoot = (commandEditor: Editor, key: NodeKey) => {
    const point = commandEditor.read.points.start(key);

    return point ? { root: point.root } : null;
  };
  const pendingChange = () => {
    const changeId = context.store.get('_changeId');

    return changeId
      ? editor.plugin(AuthoredPlugin).read.change(changeId)
      : null;
  };
  let responseAuthor: Readonly<{
    authorId: string;
    requestId: string | null;
  }> | null = null;
  const actionAuthor = () =>
    pendingChange()?.authorId ??
    (responseAuthor?.requestId === context.store.get('_requestId')
      ? responseAuthor.authorId
      : (context.store.get('authorId') ?? undefined));
  const getActionEditor = (
    commandEditor: Editor,
    targetKey?: NodeKey,
    options?: Readonly<{ useAIAuthor?: boolean }>
  ) => {
    const { _blockKey, chatNodes, chatSelection } = context.store.get();
    const selection =
      suggestionTarget?.range ?? previewAnchor?.resolve() ?? chatSelection;
    const key =
      targetKey ??
      (suggestionTarget ? undefined : (_blockKey ?? chatNodes[0]?.nodeKey));
    const target = key
      ? resolveTargetRoot(commandEditor, key)
      : {
          root: selection
            ? SelectionApi.root(selection)
            : commandEditor.read.view.root(),
        };

    if (!target) return null;

    return projectEditorView(commandEditor, {
      ...(options?.useAIAuthor === false ? {} : { authorId: actionAuthor() }),
      root: target.root ?? undefined,
    }) as AIActionEditor;
  };
  const columnGroupDescriptor = getCompiledPlatePlugin(
    editor,
    PLUGINS.columnGroup
  );
  const columnGroup = columnGroupDescriptor
    ? editor.plugin(columnGroupDescriptor)
    : undefined;
  const paragraph = editor.plugin(BaseParagraphPlugin);
  const tablePlugin = editor.plugin(BaseTablePlugin);
  const currentBlockPath = (state: AIChatInsertState) => {
    const blockKey = context.store.get('_blockKey');
    const generated = blockKey
      ? state.nodes.get(blockKey, { match: ElementApi.isElement })
      : undefined;
    const selection = state.selection();
    const selectionPath =
      state.selection.nodes().at(-1)?.[1] ?? selection?.focus.path;
    const path = generated?.[1] ?? selectionPath?.slice(0, 1) ?? [0];
    const entry = state.nodes.get(path, { match: ElementApi.isElement });
    const columnGroupSchema = columnGroup?.schema;
    const containerTypes = new Set<string>([
      ...(columnGroupSchema && 'type' in columnGroupSchema
        ? [columnGroupSchema.type]
        : []),
      ...(tablePlugin.installed ? [tablePlugin.schema.type] : []),
    ]);

    return entry && containerTypes.has(entry[0].type)
      ? (state.nodes.above()?.[1] ?? path)
      : path;
  };
  const getInsertStart = (state: AIChatInsertState) => {
    const path = currentBlockPath(state);
    const startBlock = state.nodes.get(path, {
      match: ElementApi.isElement,
    })?.[0];

    return {
      path,
      startBlock,
      startInEmptyParagraph:
        !!startBlock &&
        NodeApi.string(startBlock).length === 0 &&
        startBlock.type === paragraph.schema.type,
    };
  };
  const stop = () => {
    const hasLockedRefs =
      Object.keys(context.store.get('_lockedBlockRefs')).length > 0;
    void context.store.get().chat?.stop?.();
    context.store.set({
      ...(hasLockedRefs ? { _lockedBlockRefs: {}, _requestId: null } : {}),
      streaming: false,
    });
  };
  // Retire the request before stopping its transport, so a closed or replaced
  // request cannot publish a final draft.
  const cancel = () => {
    context.store.set({ _requestId: null, streaming: false });
    void context.store.get().chat?.stop?.();
  };
  const reviewSucceeded = (result: AuthoredResult | null) =>
    result?.status === 'applied' || result?.status === 'unchanged';
  const decideCurrentChange = (action: 'accept' | 'reject') => {
    const changeId = context.store.get('_changeId');
    if (!changeId) return null;
    const change = pendingChange();
    const authored = (
      action === 'reject' && change?.authorId
        ? projectEditorView(editor, { authorId: change.authorId })
        : editor
    ).plugin(AuthoredPlugin);
    const decided: AuthoredResult | undefined = change
      ? action === 'reject'
        ? authored.update.withdraw([change])
        : authored.update.decide({ action, changes: [change] })
      : { ids: [changeId], status: 'unchanged' };
    const result: AuthoredResult = decided ?? {
      ids: [changeId],
      status: 'invalid',
    };

    if (reviewSucceeded(result)) {
      context.store.set({ _changeId: null });
      if (action === 'reject' && change) retargetChatNodesAfterWithdraw();
    }

    return result;
  };
  const retargetChatNodesAfterWithdraw = () => {
    if (suggestionTarget?.kind !== 'blocks') return;
    const root = SelectionApi.root(suggestionTarget.range);
    const view = projectEditorView(editor, root ? { root } : {});
    const { chatNodes } = context.store.get();
    const restored = suggestionTarget.paths.map(
      (path) => view.read.nodes.get(path, { match: ElementApi.isElement })?.[0]
    );

    if (restored.length !== chatNodes.length) return;

    const nextChatNodes = chatNodes.flatMap((chatNode, index) => {
      const node = restored[index];

      return node &&
        node.type === chatNode.node.type &&
        NodeApi.string(node) === NodeApi.string(chatNode.node)
        ? [{ ...chatNode, nodeKey: view.key(node) }]
        : [];
    });

    if (nextChatNodes.length !== chatNodes.length) return;
    context.store.set({ chatNodes: nextChatNodes });
  };
  const withReviewRecords = (blocks: readonly Element[]) => {
    const { records } = editor.read.value();

    return records
      ? { children: [...blocks], records }
      : { children: [...blocks] };
  };
  // Blocks as the whole document's proposed projection shows them, without
  // review marks, since the containers around them hold the spares a build
  // there takes. A projected view's entries are already its projection's
  // blocks, and a stored view's paths name stored blocks.
  const proposedBlocks = (
    view: Editor,
    root: string,
    entries: readonly NodeEntry[]
  ) => {
    const projected =
      'preview' in view.plugin(AuthoredPlugin).read.view()
        ? null
        : getEditorAuthoredDocumentCapability(editor)?.projectBlocks(
            editor.read.value(),
            'proposed',
            getCompiledEditorSchema(editor),
            root,
            entries.map(([, path]) => path)
          );

    // A build that finds no spare reads the blocks as stored.
    return (
      projected?.ok ? projected.blocks : entries.map(([node]) => node)
    ).filter((node) => ElementApi.isElement(node));
  };
  const resetOptions = () => {
    const { chat } = context.store.get();

    previewAnchor?.release();
    previewAnchor = null;
    previewOwner = null;
    resetPreviewStream();
    suggestion = null;
    suggestionTarget = null;
    tableDraft.clear();
    aiChatCommandEditors.delete(editor);
    responseAuthor = null;
    context.store.set({
      _blockKey: null,
      _blockRefs: {},

      _changeId: null,
      _lockedBlockRefs: {},
      _requestId: null,

      _tableCellRefs: {},
      chatNodeMode: null,
      chatNodes: [],
      chatSelection: null,
      mode: 'insert',
      previewValue: [],
      refusalMessage: null,
      toolName: null,
    });
    try {
      cancel();
    } finally {
      if (chat?.messages.length) chat.clear();
    }
  };
  const resetEditor = (
    commandEditor: Editor,
    { restoreSelection = true }: { restoreSelection?: boolean } = {}
  ) => {
    const result = decideCurrentChange('reject');
    if (result && !reviewSucceeded(result)) return result;
    const restore = prepareTargetRestore(commandEditor);
    resetOptions();
    if (restoreSelection && restore && !commandEditor.read.view.isReadOnly()) {
      restore();
    }

    return result;
  };
  const hideOptions = () => {
    context.store.set({ open: false, refusalMessage: null });
  };
  // A prompt is context for a model, not a copy of the document, so content
  // Markdown cannot write stays out instead of failing the whole prompt.
  const promptMarkdown = (options: MarkdownEditorSerializeOptions) => {
    const result = editor.api.markdown.serialize({
      ...options,
      lossPolicy: 'allow',
    });
    if (result.ok) return result.data;

    throw new Error(
      result.diagnostics.map(({ message }) => message).join('\n')
    );
  };
  const scopeBlocks = (view: Editor, scope: Path) =>
    (scope.length
      ? (view.read.nodes.get(scope, { match: ElementApi.isElement })?.[0]
          .children ?? [])
      : view.read.children()
    ).filter((node): node is Element => ElementApi.isElement(node));
  const admitsAsDocument = (
    view: Editor,
    blocks: readonly Element[],
    removing: number[]
  ) =>
    blocks.length > 0 &&
    view.read((state) =>
      canPlaceBlocksAtPath(state.schema, [0], blocks, { removing })
    );
  const shallowestDocumentScope = (
    view: Editor,
    selectedPaths: readonly Path[],
    at: Range | null
  ): Path => {
    const targetPaths =
      selectedPaths.length || !at
        ? selectedPaths
        : [at.anchor.path, at.focus.path].flatMap((path) => {
            const block = view.read.nodes.block({ at: path, mode: 'lowest' });

            return block ? [block[1]] : [];
          });
    if (!targetPaths.length) return [];
    const around = targetPaths
      .map((path) => PathApi.parent(path))
      .reduce(PathApi.common);
    const documentIndexes = editor.read.children().map((_, index) => index);

    for (let depth = 0; depth <= around.length; depth++) {
      const scope = around.slice(0, depth);

      if (admitsAsDocument(view, scopeBlocks(view, scope), documentIndexes)) {
        return scope;
      }
    }

    return [];
  };
  const serializeMarkdown = (
    view: Editor,
    state: AIChatPluginReadState,
    { type }: { type: MarkdownType }
  ) => {
    if (type === 'editor') {
      const root = state.view.root() ?? SelectionApi.root(state.selection());

      if (root) {
        const rootView = projectEditorView(view, { root });
        const selection = rootView.read.selection();
        const scope = shallowestDocumentScope(
          rootView,
          rootView.read.selection.nodes().map(([, path]) => path),
          selection
        );

        return promptMarkdown({
          document: withReviewRecords(scopeBlocks(rootView, scope)),
          projection: 'proposed',
        });
      }

      const document = state.value();

      return promptMarkdown({
        document: {
          children: document.children,
          ...(document.records ? { records: document.records } : {}),
          ...(document.roots ? { roots: document.roots } : {}),
        },
        projection: 'proposed',
      });
    }
    if (type === 'block') {
      const root =
        state.view.root() ?? SelectionApi.root(state.selection()) ?? 'main';
      const blocks = proposedBlocks(view, root, state.nodes.blocks());

      if (blocks.length === 0) return '';

      return promptMarkdown({ document: { children: blocks } });
    }
    if (type === 'nodeSelection') {
      const fragment = state.fragment();
      const value: Element[] =
        fragment.length === 1 && ElementApi.isElement(fragment[0])
          ? [
              {
                children: fragment[0].children,
                type: paragraph.schema.type,
              },
            ]
          : fragment.flatMap((node) =>
              ElementApi.isElement(node) ? [node] : []
            );

      if (value.length !== fragment.length) {
        throw new Error('Node selections must contain block elements.');
      }

      return promptMarkdown({
        document: withReviewRecords(value),
        projection: 'proposed',
      });
    }
    if (type !== 'tableCellWithRef') return '';

    if (!tablePlugin.installed) return '';

    const cells = tablePlugin.read.selection()?.cells ?? [];

    if (cells.length === 0) return '';
    const root = state.view.root() ?? SelectionApi.root(state.selection());
    const tableView = root ? projectEditorView(editor, { root }) : null;
    const tableNodes = tableView?.read.nodes ?? state.nodes;
    const tableKey = (path: Path) =>
      tableView ? tableView.key(path) : state.key(path);

    const selectedNodeKeys = new Set(cells.map(([, path]) => tableKey(path)));
    const tableEntry =
      tableNodes.block({
        match: (node): node is Element =>
          ElementApi.isElement(node) && node.type === tablePlugin.schema.type,
      }) ??
      tableNodes.above({
        at: cells[0][1],
        match: (node): node is Element =>
          ElementApi.isElement(node) && node.type === tablePlugin.schema.type,
      });

    if (!tableEntry) return '';
    const [table, tablePath] = tableEntry;

    const refs: AIChatPluginState['_tableCellRefs'] = {};
    const selectedCells: Array<{ cell: Element; ref: string }> = [];
    const rows = table.children.map((row, rowIndex) => {
      if (
        !ElementApi.isElement(row) ||
        row.type !== editor.plugin(BaseTableRowPlugin).schema.type
      ) {
        throw new Error('Tables must contain table rows.');
      }

      const values = row.children.map((cell, cellIndex) => {
        if (
          !ElementApi.isElement(cell) ||
          cell.type !== editor.plugin(BaseTableCellPlugin).schema.type
        ) {
          throw new Error('Table rows must contain table cells.');
        }

        const cellPath = [...tablePath, rowIndex, cellIndex];
        const nodeKey = tableKey(cellPath);
        const cellWritable = !isAIPathNonWritable(tableView ?? view, cellPath);

        if (nodeKey && selectedNodeKeys.has(nodeKey) && cellWritable) {
          const ref = `c${selectedCells.length + 1}`;

          refs[ref] = { key: nodeKey };
          selectedCells.push({ cell, ref });

          return `<CellRef ref="${ref}" />`;
        }

        return cell.children
          .map((child) => {
            if (!ElementApi.isElement(child)) {
              throw new Error('Table cells must contain block elements.');
            }

            return promptMarkdown({ document: { children: [child] } }).trim();
          })
          .filter(Boolean)
          .join('<br/>');
      });
      const markdown = `| ${values.join(' | ')} |`;

      return rowIndex === 0
        ? `${markdown}\n| ${values.map(() => '---').join(' | ')} |`
        : markdown;
    });
    const cellBlocks = selectedCells
      .map(({ cell, ref }) => {
        if (
          !cell.children.every((node): node is Element =>
            ElementApi.isElement(node)
          )
        ) {
          throw new Error('Table cells must contain block elements.');
        }

        return `<Cell ref="${ref}">\n${promptMarkdown({
          document: { children: cell.children },
        }).trim()}\n</Cell>`;
      })
      .join('\n\n');

    if (!context.store.get('_requestId')) {
      context.store.set({ _tableCellRefs: refs });
    }

    return `${rows.join('\n')}\n\n${cellBlocks}`;
  };
  const getRequestContext = (
    commandEditor: Editor,
    at: Range | null,
    selectedNodePaths?: readonly Path[]
  ): AIChatRequestContext => {
    const current =
      at ?? commandEditor.read.selection() ?? editor.read.selection();
    const root = current
      ? SelectionApi.root(current)
      : commandEditor.read.view.root();
    const requestEditor = projectEditorView(
      commandEditor,
      root ? { root } : {}
    );
    const viewAt = at
      ? {
          ...at,
          anchor: { offset: at.anchor.offset, path: at.anchor.path },
          focus: { offset: at.focus.offset, path: at.focus.path },
        }
      : null;
    const selectedPaths =
      selectedNodePaths ??
      requestEditor.read.selection.nodes().map(([, path]) => [...path]);
    const scope = root
      ? shallowestDocumentScope(requestEditor, selectedPaths, viewAt)
      : [];
    const inScope = (path: Path) => PathApi.relative(path, scope);
    const requestAt = viewAt
      ? {
          ...viewAt,
          anchor: { ...viewAt.anchor, path: inScope(viewAt.anchor.path) },
          focus: { ...viewAt.focus, path: inScope(viewAt.focus.path) },
        }
      : null;
    const [firstSelectedNodePath, ...remainingSelectedNodePaths] =
      selectedPaths.map(inScope);
    const isNodeSelecting = !!firstSelectedNodePath;
    const nodeSelection = (() => {
      if (!firstSelectedNodePath || !requestAt) return null;

      const paths: [Path, ...Path[]] = [
        firstSelectedNodePath,
        ...remainingSelectedNodePaths,
      ];
      const findEndpoint = (pointPath: Path) =>
        paths.find(
          (path) =>
            PathApi.equals(path, pointPath) ||
            PathApi.isAncestor(path, pointPath)
        );
      const anchorPath = findEndpoint(requestAt.anchor.path);
      const focusPath = findEndpoint(requestAt.focus.path);

      if (!anchorPath || !focusPath) {
        throw new Error(
          'Node selection endpoints must resolve in the request.'
        );
      }

      return {
        anchorPath,
        focusPath,
        mode: requestEditor.read.selection.nodeMode() ?? 'block',
        paths,
      };
    })();
    const blockRefs: AIChatPluginState['_blockRefs'] = {};
    const blocks = (
      isNodeSelecting
        ? requestEditor.read.nodes.blocks()
        : requestEditor.read.nodes.blocks({
            at: viewAt && RangeApi.isExpanded(viewAt) ? viewAt : scope,
          })
    ).flatMap(([, path], index) => {
      const key = requestEditor.key(path);

      if (!key) return [];

      const ref = `b${index + 1}`;

      blockRefs[ref] = { key };

      return [{ path: inScope(path), ref }];
    });
    const tableCellRefs: AIChatPluginState['_tableCellRefs'] = {};
    const tableCells: AIChatRequestNodeRef[] = [];

    let isMultiCellTable = false;

    if (tablePlugin.installed) {
      const selectedCells =
        requestEditor
          .plugin(BaseTablePlugin)
          .read.selection(
            isNodeSelecting || !viewAt ? undefined : { at: viewAt }
          )?.cells ?? [];

      isMultiCellTable = selectedCells.length > 1;
      let cellRefIndex = 0;

      for (const [, path] of selectedCells) {
        if (isAIPathNonWritable(requestEditor, path)) continue;

        const key = requestEditor.key(path);

        if (!key) continue;

        cellRefIndex += 1;
        const ref = `c${cellRefIndex}`;

        tableCellRefs[ref] = { key };
        tableCells.push({ path: inScope(path), ref });
      }
    }

    const selectedBlockEntries: ReadonlyArray<readonly [Element, Path]> =
      isMultiCellTable
        ? []
        : isNodeSelecting
          ? selectedPaths.flatMap((path) => {
              const entry = requestEditor.read.nodes.get(path, {
                match: ElementApi.isElement,
              });

              return entry ? [entry] : [];
            })
          : viewAt && RangeApi.isExpanded(viewAt)
            ? resolveAISelectedBlocks(requestEditor, viewAt).entries
            : [];
    const lockedBlockRefs: AIChatPluginState['_lockedBlockRefs'] = {};
    const lockedBlocks: AIChatRequestNodeRef[] = [];
    let lockedRefIndex = 0;

    for (const [, path] of selectedBlockEntries) {
      if (!isAIPathNonWritable(requestEditor, path)) continue;

      const key = requestEditor.key(path);

      if (!key) continue;

      lockedRefIndex += 1;
      const ref = `l${lockedRefIndex}`;

      lockedBlockRefs[ref] = { key };
      lockedBlocks.push({ path: inScope(path), ref });
    }

    context.store.set({
      _blockRefs: blockRefs,
      _lockedBlockRefs: lockedBlockRefs,
      _tableCellRefs: tableCellRefs,
    });

    return {
      children: scopeBlocks(requestEditor, scope).map(withoutReviewMarks),
      nodeSelection,
      refs: {
        blocks,
        ...(lockedBlocks.length > 0 ? { lockedBlocks } : {}),
        tableCells,
      },
      selection: requestAt,
    };
  };
  const hasEditableRequestTarget = (
    commandEditor: Editor,
    at: Range | null,
    selectedNodePaths: readonly Path[],
    requestContext: AIChatRequestContext
  ): boolean => {
    const current =
      at ?? commandEditor.read.selection() ?? editor.read.selection();
    const root = current
      ? SelectionApi.root(current)
      : commandEditor.read.view.root();
    const view = projectEditorView(commandEditor, root ? { root } : {});
    const viewAt = at
      ? {
          ...at,
          anchor: { offset: at.anchor.offset, path: at.anchor.path },
          focus: { offset: at.focus.offset, path: at.focus.path },
        }
      : null;

    if (tablePlugin.installed && (selectedNodePaths.length > 0 || viewAt)) {
      const selectedCells =
        view
          .plugin(BaseTablePlugin)
          .read.selection(
            selectedNodePaths.length > 0 || !viewAt ? undefined : { at: viewAt }
          )?.cells ?? [];

      if (selectedCells.length > 1) {
        return requestContext.refs.tableCells.length > 0;
      }
    }

    if (selectedNodePaths.length > 0) {
      return (
        (requestContext.refs.lockedBlocks?.length ?? 0) <
        selectedNodePaths.length
      );
    }

    if (!viewAt) return true;
    if (!RangeApi.isExpanded(viewAt)) {
      const caretBlock = view.read.nodes.block({ at: viewAt.anchor });

      return !caretBlock || !isAIPathNonWritable(view, caretBlock[1]);
    }

    const resolved = resolveAISelectedBlocks(view, viewAt);

    if (resolved.partialLockedContainer || resolved.entries.length === 0) {
      return false;
    }

    return (
      (requestContext.refs.lockedBlocks?.length ?? 0) < resolved.entries.length
    );
  };
  const resolvePrompt = (
    prompt: EditorPrompt,
    params: {
      editor: Editor;
      isNodeSelecting: boolean;
      isSelecting: boolean;
    }
  ) => {
    if (typeof prompt === 'function') return prompt(params);
    if (typeof prompt === 'string') return prompt;
    if (params.isNodeSelecting && prompt.nodeSelecting) {
      return prompt.nodeSelecting;
    }
    if (params.isSelecting && prompt.selecting) return prompt.selecting;

    return prompt.default;
  };
  const getPrompt = (
    state: AIChatPromptState,
    { prompt = '' }: { prompt?: EditorPrompt }
  ) =>
    resolvePrompt(prompt, {
      editor,
      isNodeSelecting: state.selection.nodes().length > 0,
      isSelecting: state.selection.isExpanded(),
    });
  const parseSuggestion = (
    answer: readonly Descendant[],
    target: AISuggestionTarget
  ) => {
    const snapshots = context.store.get('chatNodes');
    let source: Descendant[] = cloneDeep(snapshots.map(({ node }) => node));
    let tableCellSource = false;
    const first = source[0];

    if (
      source.length === 1 &&
      ElementApi.isElement(first) &&
      tablePlugin.installed &&
      first.type === tablePlugin.schema.type &&
      first.children.length === 1
    ) {
      const row = first.children[0];
      const cell =
        ElementApi.isElement(row) && row.children.length === 1
          ? row.children[0]
          : undefined;
      const tableCell = editor.plugin(BaseTableCellPlugin);

      if (
        tableCell.installed &&
        ElementApi.isElement(cell) &&
        cell.type === tableCell.schema.type
      ) {
        source = [...cell.children];
        tableCellSource = true;
      }
    }
    if (!tableCellSource && ElementApi.isElementList(answer)) {
      if (target.kind === 'blocks') {
        return suggestionBlocks(editor, editor.read, {
          answer,
          roundTrip: target.roundTrip,
          source: target.source,
        });
      }

      const block = source[0];

      return landAIOutput(editor, editor.read, answer, {
        block: ElementApi.isElement(block) ? block : undefined,
        kind: 'kept',
      });
    }

    return answer.map((node, index) => {
      const sourceNode = source[index];

      if (
        !ElementApi.isElement(node) ||
        !ElementApi.isElement(sourceNode) ||
        sourceNode.type !== node.type
      ) {
        return node;
      }

      return {
        ...extractCopiedBlockProps(sourceNode, editor.read.schema, {
          preserveIdentity: true,
        }),
        ...node,
        children: node.children,
      };
    });
  };
  const finishCompleteAction = () => {
    try {
      resetOptions();
    } finally {
      hideOptions();
    }
  };
  const landAndClose = (
    actionEditor: AIActionEditor | null,
    land: (tx: AIActionTransaction) => boolean
  ) => {
    if (!actionEditor) return;

    let closed = false;
    let lockedRefusal = false;
    context.store.set({ refusalMessage: null });
    const stopRefusals = subscribeEditorRefusals(actionEditor, (refusal) => {
      if (typeof refusal !== 'object' || refusal === null) return;

      const record = refusal as Record<string, unknown>;

      if (
        record.reason === 'block-locked' ||
        (record.reason === 'node-write-veto' &&
          hasNonWritableAt(actionEditor, actionEditor.read.selection()))
      ) {
        lockedRefusal = true;
      }
    });
    let landed: boolean | undefined;

    try {
      landed = actionEditor.update((tx, { afterCommit }) => {
        if (!land(tx)) return false;
        afterCommit(() => {
          closed = true;
          finishCompleteAction();
        });
        return true;
      });
    } finally {
      stopRefusals();
    }
    if (lockedRefusal) {
      context.store.set({
        refusalMessage:
          'This selection contains a locked block. Unlock it or insert below instead.',
      });
      return;
    }
    if (landed && !closed) finishCompleteAction();
  };
  const getActionChatBlocks = (tx: AIActionTransaction) => {
    const chatNodes = context.store.get('chatNodes');
    const entries = chatNodes.flatMap(({ nodeKey }) => {
      const entry = tx.nodes.get(nodeKey, {
        match: ElementApi.isElement,
      });

      return entry ? [entry] : [];
    });

    if (
      entries.length !== chatNodes.length ||
      new Set(entries.map(([node]) => tx.key(node))).size !== chatNodes.length
    ) {
      return [];
    }

    return entries.toSorted(([, a], [, b]) => PathApi.compare(a, b));
  };
  const selectActionEntries = (
    tx: AIActionTransaction,
    entries: ReadonlyArray<NodeEntry<Element>>
  ) => {
    tx.selection.setNodes(entries.map(([node]) => node));
  };
  const resolveActionBlocks = (tx: AIActionTransaction, nodes: Element[]) => {
    const entries = nodes.flatMap((node) => {
      const entry = tx.nodes.get(tx.key(node), {
        match: ElementApi.isElement,
      });

      return entry ? [entry] : [];
    });

    if (entries.length !== nodes.length) {
      throw new Error('Inserted AI blocks must resolve exactly once.');
    }

    return entries;
  };
  const insertActionBlocks = (
    tx: AIActionTransaction,
    source: Element[],
    format: 'all' | 'none' | 'single',
    target: NodeEntry<Element>
  ) => {
    const anchor = resolveInsertionAnchor(editor, tx, target);
    // An answer that lands past its source, such as after the closed Details of
    // a title, takes none of the source's formatting: a copied title type has no
    // place outside its Details.
    const blocks = formatAIOutput({
      blocks: source,
      format: anchor === target ? format : 'none',
      schema: editor.read.schema,
      sourceBlock: target[0],
    });

    if (!blocks) return false;
    tx.history.newBatch();

    const nodes = placeActionBlocks(
      tx,
      landAIOutput(editor, tx, blocks, { block: anchor[0], kind: 'kept' }),
      PathApi.next(anchor[1])
    );

    const inserted =
      nodes && tx.blocks.insert(nodes, { after: tx.key(anchor[0]) });

    if (!inserted) return false;
    tx.selection.setNodes(inserted);

    return true;
  };
  const placeActionBlocks = (
    tx: AIActionTransaction,
    nodes: readonly Element[],
    first: Path,
    // A caller that writes through tx.nodes.insert or tx.nodes.replace passes
    // the sibling indexes it removes, because neither checks how many children
    // the parent can hold; tx.blocks.insert and tx.slice.replace refuse alone.
    removing?: readonly number[]
  ) => {
    const parentPath = PathApi.parent(first);
    const index = first.at(-1) ?? 0;
    const placed: Element[] = [];

    for (const [offset, node] of nodes.entries()) {
      const block = placeElementAt(tx.schema, node, {
        at: [...parentPath, index + offset],
        root: tx.view.root(),
      });

      if (!block) return null;
      placed.push(block);
    }

    if (
      removing &&
      !canPlaceBlocksAtPath(tx.schema, first, placed, {
        removing,
        root: tx.view.root(),
      })
    ) {
      return null;
    }

    return placed;
  };
  const replaceActionBlocks = (
    tx: AIActionTransaction,
    nodes: Element[],
    entries: ReadonlyArray<NodeEntry<Element>>
  ) => {
    const selectedKeys = entries.map(([node]) => tx.key(node));
    const firstKey = selectedKeys[0];
    const first = entries[0];

    if (!firstKey || !first) return false;
    const removing = entries.flatMap(([, path]) =>
      PathApi.equals(PathApi.parent(path), PathApi.parent(first[1]))
        ? [path.at(-1) ?? 0]
        : []
    );
    const replacingFirst = placeActionBlocks(tx, nodes, first[1], removing);
    const keepingRequiredFirst = replacingFirst
      ? null
      : placeActionBlocks(tx, nodes, PathApi.next(first[1]));
    const landed = replacingFirst ?? keepingRequiredFirst;

    if (!landed) return false;
    if (replacingFirst) tx.nodes.insert(replacingFirst, { at: firstKey });
    else if (!tx.blocks.insert(landed, { after: firstKey })) return false;
    selectActionEntries(tx, resolveActionBlocks(tx, landed));

    for (const key of (replacingFirst
      ? selectedKeys
      : selectedKeys.slice(1)
    ).toReversed()) {
      tx.nodes.remove({ at: key });
    }

    return true;
  };
  const getActionPreviewSource = () => {
    if (
      !previewOwner?.final ||
      previewOwner.requestId !== context.store.get('_requestId')
    ) {
      return undefined;
    }
    const source = [...context.store.get('previewValue')];

    if (source.every((node) => editor.read.nodes.isEmpty(node))) {
      return undefined;
    }

    return source;
  };
  const writeSuggestion = (
    tx: AIActionTransaction,
    target: AISuggestionTarget,
    nextNodes: Descendant[]
  ) => {
    const paths = target.kind === 'blocks' ? target.paths : [];
    const sourceNodes = paths.flatMap((path) => {
      const entry = tx.nodes.get(path, { match: ElementApi.isElement });

      return entry ? [entry[0]] : [];
    });

    if (target.kind === 'blocks') {
      const minimal = applyMinimalTextBlockEdits(
        tx,
        sourceNodes,
        paths,
        nextNodes
      );

      if (minimal !== null) return minimal;
    }

    return tx.slice.replace(
      ContentSlice.fromJSON({
        content: nextNodes,
        openEnd: 0,
        openStart: 0,
      }),
      { at: target.range }
    );
  };
  const LOCKED_BLOCK_REFUSAL_MESSAGE =
    'This selection contains a locked block. Unlock it or insert below instead.';
  const isLockRefusalRecord = (record: unknown): boolean => {
    const reason =
      record && typeof record === 'object'
        ? (record as { reason?: unknown }).reason
        : undefined;

    return reason === 'block-locked' || reason === 'node-write-veto';
  };
  const applyMinimalTextBlockEdits = (
    tx: AIActionTransaction,
    sourceNodes: readonly Element[],
    paths: readonly Path[],
    nextNodes: readonly Descendant[]
  ): boolean | null => {
    if (
      sourceNodes.length !== paths.length ||
      sourceNodes.length !== nextNodes.length ||
      !isEqual(sourceNodes.map(withoutText), nextNodes.map(withoutText))
    ) {
      return null;
    }

    const edits = sourceNodes.flatMap((sourceNode, blockIndex) => {
      const nextNode = nextNodes[blockIndex];
      const blockPath = paths[blockIndex];

      if (!nextNode || !blockPath) return [];
      const afterTexts = [...NodeApi.texts(nextNode)];

      return [...NodeApi.texts(sourceNode)].flatMap(
        ([before, path], textIndex) => {
          const after = afterTexts[textIndex]?.[0];

          return after && before.text !== after.text
            ? textEdits(before.text, after.text).map((edit) => ({
                ...edit,
                path: [...blockPath, ...path],
              }))
            : [];
        }
      );
    });

    for (const { from, path, text, to } of edits.toSorted(
      (left, right) =>
        PathApi.compare(right.path, left.path) || right.from - left.from
    )) {
      if (to > from) {
        tx.text.delete({
          at: {
            anchor: { offset: from, path },
            focus: { offset: to, path },
          },
        });
      }
      if (text) tx.text.insert(text, { at: { offset: from, path } });
    }

    return edits.length > 0;
  };
  const buildTableDraftPreview = (
    actionEditor: Editor,
    node: Descendant,
    path: Path
  ): Descendant => {
    if (!ElementApi.isElement(node)) return node;

    const key = actionEditor.key(path);
    const rawDraft = key ? tableDraft.get(key) : undefined;
    const draft =
      key && rawDraft && isAIPathNonWritable(actionEditor, path)
        ? (tableDraft.delete(key), undefined)
        : rawDraft;
    const { locked: _locked, ...rest } = node;

    return {
      ...rest,
      children:
        draft?.children ??
        node.children.map((child, index) =>
          buildTableDraftPreview(actionEditor, child, [...path, index])
        ),
    };
  };
  const stripLockedDeep = <N extends Descendant>(node: N): N => {
    if (!ElementApi.isElement(node)) return node;

    const { locked: _locked, ...rest } = node;

    return {
      ...rest,
      children: node.children.map(stripLockedDeep),
    } as N;
  };
  const resolveOrderedTargetEntries = (
    actionEditor: Editor,
    targetKeys: readonly NodeKey[]
  ): Array<readonly [Element, Path]> | null => {
    if (
      targetKeys.length === 0 ||
      new Set(targetKeys).size !== targetKeys.length
    ) {
      return null;
    }

    const entries = targetKeys.flatMap((key) => {
      const entry = actionEditor.read.nodes.get(key, {
        match: ElementApi.isElement,
      });

      return entry ? [entry] : [];
    });

    if (entries.length !== targetKeys.length) return null;

    return entries.toSorted(([, a], [, b]) => PathApi.compare(a, b));
  };
  const withdrawPendingChange = (
    actionEditor: Editor,
    currentChangeId: string | null
  ): boolean => {
    const previous = currentChangeId
      ? editor.plugin(AuthoredPlugin).read.change(currentChangeId)
      : null;

    if (!previous) return true;

    let withdrawn = false;
    actionEditor.update((tx, { afterCommit }) => {
      tx.history.merge();
      tx.plugin(AuthoredPlugin).withdraw([previous]);
      afterCommit(({ snapshot }) => {
        withdrawn = true;
        suggestion &&= { ...suggestion, children: snapshot.children };
      });
    });

    return (
      withdrawn &&
      (!suggestion || actionEditor.read.children() === suggestion.children)
    );
  };
  const normalizeUnlockedListRun = (
    sourceRun: readonly Element[],
    nextRun: Element[]
  ): Element[] => {
    const firstSource = sourceRun[0];

    if (
      !firstSource ||
      !sourceRun.every((node) => isListItem(node)) ||
      !nextRun.every((node) => isListItem(node))
    ) {
      return nextRun;
    }

    const baseIndent =
      typeof firstSource.indent === 'number' ? firstSource.indent : undefined;
    const uniformIndent =
      baseIndent !== undefined &&
      sourceRun.every((node) => node.indent === baseIndent);
    const sharedListId =
      uniformIndent &&
      typeof firstSource.listId === 'string' &&
      sourceRun.every((node) => node.listId === firstSource.listId)
        ? firstSource.listId
        : undefined;
    const firstNextIndent =
      typeof nextRun[0]?.indent === 'number' ? nextRun[0].indent : undefined;
    const indentDelta =
      uniformIndent && firstNextIndent !== undefined
        ? baseIndent - firstNextIndent
        : 0;
    const sourceHadListStart = Object.hasOwn(firstSource, 'listStart');

    return nextRun.map((node, index) => {
      const updated: Record<string, unknown> = { ...node };

      if (sharedListId) updated.listId = sharedListId;
      if (indentDelta > 0 && typeof node.indent === 'number') {
        updated.indent = node.indent + indentDelta;
      }
      if (
        index === 0 &&
        !sourceHadListStart &&
        Object.hasOwn(updated, 'listStart')
      ) {
        delete updated.listStart;
      }

      return updated as Element;
    });
  };
  const writeUnlockedRun = (
    tx: AIActionTransaction,
    sourceRun: ReadonlyArray<readonly [Element, Path]>,
    nextNodes: readonly Element[],
    insertAt: Path | null
  ): boolean => {
    if (sourceRun.length === 0) {
      if (nextNodes.length === 0 || !insertAt) return false;

      tx.nodes.insert(cloneDeep([...nextNodes]), { at: insertAt });

      return true;
    }

    if (nextNodes.length === 0) {
      for (const [, path] of sourceRun.toReversed()) {
        tx.nodes.remove({ at: path });
      }

      return true;
    }

    const sourceNodes = sourceRun.map(([node]) => node);
    const sourcePaths = sourceRun.map(([, path]) => path);
    const minimal = applyMinimalTextBlockEdits(
      tx,
      sourceNodes,
      sourcePaths,
      nextNodes
    );

    if (minimal !== null) return minimal;

    const first = sourceRun[0];
    const last = sourceRun.at(-1);

    if (!first || !last) return false;

    const anchor = tx.points.start(first[1]);
    const focus = tx.points.end(last[1]);

    if (!anchor || !focus) return false;

    return tx.slice.replace(
      ContentSlice.fromJSON({
        content: cloneDeep([...nextNodes]),
        openEnd: 0,
        openStart: 0,
      }),
      { at: { anchor, focus } }
    );
  };
  const applySuggestion = (
    commandEditor: Editor,
    content: string,
    { requestId }: { requestId?: string | null } = {}
  ) => {
    const state = context.store.get();
    if (requestId !== undefined && requestId !== state._requestId) return false;
    const actionEditor = getActionEditor(commandEditor);
    if (!actionEditor || actionEditor.read.view.isReadOnly()) return false;
    const sourceRoots = new Set(
      state.chatNodes.map(
        ({ nodeKey }) => resolveTargetRoot(commandEditor, nodeKey)?.root
      )
    );
    const root = actionEditor.read.view.root();

    if (
      !suggestionTarget &&
      (sourceRoots.size !== 1 || !sourceRoots.has(root))
    ) {
      return false;
    }
    const capturedSelection = resolveChatSelection();
    if (state.chatSelection && !capturedSelection) return false;

    const currentChangeId = state._changeId;
    const lockedRefs = state._lockedBlockRefs;
    const expectedLockedRefs = Object.keys(lockedRefs);
    const failLockedSuggestion = (message: string) => {
      const result = decideCurrentChange('reject');

      if (!result || reviewSucceeded(result)) {
        suggestion = null;
        suggestionTarget = null;
      }
      context.store.set({ refusalMessage: message });

      return false;
    };

    if (expectedLockedRefs.length > 0) {
      const parsedPlaceholders = editor.api.markdown.parsePlaceholders(
        content,
        {
          tag: LOCKED_BLOCK_PLACEHOLDER_TAG,
        }
      );

      if (!parsedPlaceholders.ok) {
        return failLockedSuggestion(
          'AI response altered or omitted a locked block and was not applied.'
        );
      }

      const actualRefs = parsedPlaceholders.segments.flatMap((segment) =>
        segment.kind === 'placeholder' ? [segment.ref] : []
      );

      if (
        actualRefs.length !== expectedLockedRefs.length ||
        actualRefs.some((ref, index) => ref !== expectedLockedRefs[index])
      ) {
        return failLockedSuggestion(
          'AI response altered or omitted a locked block and was not applied.'
        );
      }

      const ordered = resolveOrderedTargetEntries(
        actionEditor,
        state.chatNodes.map(({ nodeKey }) => nodeKey)
      );
      if (!ordered) return false;
      const isContiguous = ordered.every(([, path], index) => {
        if (index === 0) return true;
        const previous = ordered[index - 1];

        return (
          previous !== undefined &&
          PathApi.equals(path, PathApi.next(previous[1]))
        );
      });
      if (!isContiguous) {
        return failLockedSuggestion(
          'Selected blocks are not contiguous or changed before AI finished.'
        );
      }
      const lockedEntries: Array<readonly [Element, Path]> = [];
      const lockedIndices: number[] = [];

      for (const ref of expectedLockedRefs) {
        const key = lockedRefs[ref]?.key;
        const index = key
          ? ordered.findIndex(([node]) => actionEditor.key(node) === key)
          : -1;
        const previousIndex = lockedIndices.at(-1) ?? -1;
        const lockedEntry = index >= 0 ? ordered[index] : undefined;

        if (!lockedEntry || index <= previousIndex) {
          return failLockedSuggestion(
            'A locked block in this selection moved or changed before AI finished.'
          );
        }

        lockedIndices.push(index);
        lockedEntries.push(lockedEntry);
      }

      const sourceRuns: Array<Array<readonly [Element, Path]>> = [];
      let cursor = 0;

      for (const lockedIndex of lockedIndices) {
        sourceRuns.push(ordered.slice(cursor, lockedIndex));
        cursor = lockedIndex + 1;
      }
      sourceRuns.push(ordered.slice(cursor));

      for (const run of sourceRuns) {
        for (const [, path] of run) {
          if (isAIPathNonWritable(actionEditor, path)) {
            return failLockedSuggestion(
              'A selected block was locked while AI was responding. Unlock it or try again.'
            );
          }
        }
      }

      const answerRuns: Element[][] = Array.from(
        { length: expectedLockedRefs.length + 1 },
        () => []
      );
      let slotIndex = 0;

      for (const segment of parsedPlaceholders.segments) {
        if (segment.kind === 'placeholder') {
          slotIndex += 1;
        } else {
          answerRuns[slotIndex]?.push(...segment.nodes);
        }
      }

      if (suggestion && actionEditor.read.children() !== suggestion.children) {
        return false;
      }
      if (!withdrawPendingChange(actionEditor, currentChangeId)) {
        return false;
      }

      const preparedRuns = sourceRuns.map((sourceRun, index) => {
        const answerRun = answerRuns[index] ?? [];

        if (sourceRun.length === 0 || answerRun.length === 0) {
          return answerRun;
        }

        const sourceNodes = proposedBlocks(
          actionEditor,
          root ?? 'main',
          sourceRun
        );
        const serialized =
          sourceNodes.length > 0
            ? editor.api.markdown.serialize({
                document: { children: sourceNodes },
                lossPolicy: 'allow',
              })
            : null;
        const reparsed = serialized?.ok
          ? editor.api.markdown.parseSlice(serialized.data, {
              lossPolicy: 'allow',
            })
          : undefined;
        const roundTrip =
          reparsed?.ok && ElementApi.isElementList(reparsed.slice.content)
            ? reparsed.slice.content
            : null;
        const fitted = suggestionBlocks(editor, actionEditor.read, {
          answer: answerRun,
          roundTrip,
          source: sourceNodes,
        });

        return normalizeUnlockedListRun(sourceNodes, fitted);
      });

      const unlockedResponse: Element[] = [];

      for (let index = 0; index < preparedRuns.length; index += 1) {
        unlockedResponse.push(
          ...(preparedRuns[index] ?? []).map(stripLockedDeep)
        );
        const lockedEntry = lockedEntries[index];

        if (lockedEntry && !Object.hasOwn(lockedEntry[0], 'childRoots')) {
          unlockedResponse.push(stripLockedDeep(lockedEntry[0]));
        }
      }

      const first = ordered[0];
      const last = ordered.at(-1);
      const anchor = first ? actionEditor.read.points.start(first[1]) : null;
      const focus = last ? actionEditor.read.points.end(last[1]) : null;
      const range =
        capturedSelection ??
        (anchor && focus
          ? { anchor, focus }
          : actionEditor.read.ranges.fromEntries(ordered));

      if (!range) return false;

      const target: AISuggestionTarget = {
        kind: 'blocks',
        paths: ordered.map(([, path]) => path),
        range,
        roundTrip: null,
        source: proposedBlocks(actionEditor, root ?? 'main', ordered),
      };

      let publishedChangeId: string | null = null;
      let lockedRefusal = false;
      const unsubscribe = subscribeEditorRefusals(actionEditor, (record) => {
        if (isLockRefusalRecord(record)) {
          lockedRefusal = true;
        }
      });
      const publish = (
        changeId: string | null,
        children: readonly unknown[] = actionEditor.read.children()
      ) => {
        publishedChangeId = changeId;
        suggestion = { children, response: unlockedResponse };
        suggestionTarget = target;
        resetPreviewStream();
        context.store.set({
          _changeId: changeId,
          previewValue: [],
          refusalMessage: null,
        });
        const published = pendingChange();
        if (published) {
          responseAuthor = {
            authorId: published.authorId,
            requestId: context.store.get('_requestId'),
          };
        }
      };

      let proposed: boolean | undefined;

      try {
        proposed = actionEditor.update((tx, { afterCommit }) => {
          const changeId = tx
            .plugin(AuthoredPlugin)
            .propose(
              currentChangeId ? { changeId: currentChangeId } : undefined
            );
          if (currentChangeId) tx.history.merge();
          else tx.history.newBatch();

          let mutated = false;

          for (let index = sourceRuns.length - 1; index >= 0; index -= 1) {
            const sourceRun = sourceRuns[index] ?? [];
            const nextRun = preparedRuns[index] ?? [];
            const lockedAfter = lockedEntries[index];
            const lastLocked = lockedEntries.at(-1);
            const insertAt =
              sourceRun.length === 0
                ? lockedAfter
                  ? lockedAfter[1]
                  : lastLocked
                    ? PathApi.next(lastLocked[1])
                    : null
                : null;

            if (writeUnlockedRun(tx, sourceRun, nextRun, insertAt)) {
              mutated = true;
            }
          }

          if (mutated) {
            afterCommit(({ snapshot }) => publish(changeId, snapshot.children));
          }

          return true;
        });
      } finally {
        unsubscribe();
      }

      if (lockedRefusal || !proposed) {
        context.store.set({ refusalMessage: LOCKED_BLOCK_REFUSAL_MESSAGE });

        return false;
      }
      if (publishedChangeId === null) publish(null);

      return publishedChangeId !== null;
    }

    const parsed = editor.api.markdown.parseSlice(content);

    // A response Markdown cannot represent clears the draft, so an earlier
    // response cannot be accepted in its place.
    if (!parsed.ok) {
      const result = decideCurrentChange('reject');
      if (!result || reviewSucceeded(result)) {
        suggestion = null;
        suggestionTarget = null;
      }

      return false;
    }

    const targetKeys = state.chatNodes.map(({ nodeKey }) => nodeKey);
    if (
      targetKeys.length === 0 ||
      new Set(targetKeys).size !== targetKeys.length
    ) {
      return false;
    }
    let target = suggestionTarget;

    if (!target) {
      const ordered = resolveOrderedTargetEntries(actionEditor, targetKeys);
      if (!ordered) return false;
      const first = ordered[0];
      const last = ordered.at(-1);
      if (!first || !last) return false;
      const anchor = actionEditor.read.points.start(first[1]);
      const focus = actionEditor.read.points.end(last[1]);
      const capturedEdges = capturedSelection
        ? RangeApi.edges(capturedSelection)
        : null;
      const coversWholeBlocks =
        !capturedEdges ||
        (!!anchor &&
          !!focus &&
          PointApi.equals(capturedEdges[0], anchor) &&
          PointApi.equals(capturedEdges[1], focus));

      const range =
        capturedSelection ??
        (anchor && focus
          ? { anchor, focus }
          : actionEditor.read.ranges.fromEntries(ordered));

      if (!range) return false;
      if (coversWholeBlocks) {
        const source = proposedBlocks(actionEditor, root ?? 'main', ordered);
        const serialized =
          source.length > 0
            ? editor.api.markdown.serialize({ document: { children: source } })
            : null;
        const reparsed = serialized?.ok
          ? editor.api.markdown.parseSlice(serialized.data)
          : undefined;

        target = {
          kind: 'blocks',
          paths: ordered.map(([, path]) => path),
          range,
          roundTrip:
            reparsed?.ok && ElementApi.isElementList(reparsed.slice.content)
              ? reparsed.slice.content
              : null,
          source,
        };
      } else {
        target = { kind: 'text', range };
      }
    }
    const nextNodes = parseSuggestion(parsed.slice.content, target);
    if (suggestion && actionEditor.read.children() !== suggestion.children) {
      return false;
    }
    if (!withdrawPendingChange(actionEditor, currentChangeId)) {
      return false;
    }

    const response = parsed.slice.content.filter((node): node is Element =>
      ElementApi.isElement(node)
    );
    let publishedChangeId: string | null = null;
    let lockedRefusal = false;
    const unsubscribe = subscribeEditorRefusals(actionEditor, (record) => {
      if (isLockRefusalRecord(record)) {
        lockedRefusal = true;
      }
    });
    const publish = (
      changeId: string | null,
      children: readonly unknown[] = actionEditor.read.children()
    ) => {
      publishedChangeId = changeId;
      suggestion = { children, response };
      suggestionTarget = target;
      resetPreviewStream();
      context.store.set({
        _changeId: changeId,
        previewValue: [],
        refusalMessage: null,
      });
      const published = pendingChange();
      if (published) {
        responseAuthor = {
          authorId: published.authorId,
          requestId: context.store.get('_requestId'),
        };
      }
    };
    let proposed: boolean | undefined;

    try {
      proposed = actionEditor.update((tx, { afterCommit }) => {
        const changeId = tx
          .plugin(AuthoredPlugin)
          .propose(currentChangeId ? { changeId: currentChangeId } : undefined);
        if (currentChangeId) tx.history.merge();
        else tx.history.newBatch();
        if (writeSuggestion(tx, target, nextNodes)) {
          afterCommit(({ snapshot }) => publish(changeId, snapshot.children));
        }
        return true;
      });
    } finally {
      unsubscribe();
    }

    if (lockedRefusal) {
      context.store.set({ refusalMessage: LOCKED_BLOCK_REFUSAL_MESSAGE });

      return false;
    }
    if (proposed && publishedChangeId === null) publish(null);

    return publishedChangeId !== null;
  };
  const acceptAIResponse = (commandEditor: Editor) => {
    if (context.store.get('_changeId')) {
      const result = decideCurrentChange('accept');
      if (result && reviewSucceeded(result)) finishCompleteAction();
      return result;
    }
    responseAuthor = null;
    if (tableDraft.size > 0) {
      const actionEditor = getActionEditor(commandEditor, undefined, {
        useAIAuthor: false,
      });

      if (!actionEditor || actionEditor.read.view.isReadOnly()) {
        return undefined;
      }

      const lockedKeys: NodeKey[] = [];
      let remainingTable: readonly [Element, Path] | null = null;

      for (const [key] of tableDraft) {
        const rootMatches =
          resolveTargetRoot(commandEditor, key)?.root ===
          actionEditor.read.view.root();
        const entry = rootMatches
          ? actionEditor.read.nodes.get(key, { match: ElementApi.isElement })
          : undefined;

        if (!entry) continue;
        if (isAIPathNonWritable(actionEditor, entry[1])) {
          lockedKeys.push(key);
        } else if (!remainingTable) {
          remainingTable =
            actionEditor.read.nodes.above({
              at: entry[1],
              match: (node): node is Element =>
                ElementApi.isElement(node) &&
                node.type === tablePlugin.schema.type,
            }) ?? null;
        }
      }

      if (lockedKeys.length > 0) {
        for (const key of lockedKeys) tableDraft.delete(key);

        if (tableDraft.size === 0) {
          context.store.set({
            previewValue: [],
            refusalMessage:
              'All staged table cells are now locked. Unlock a cell or discard this draft.',
          });

          return undefined;
        }

        const preview = remainingTable
          ? buildTableDraftPreview(
              actionEditor,
              remainingTable[0],
              remainingTable[1]
            )
          : null;

        context.store.set({
          previewValue:
            preview && ElementApi.isElement(preview) ? [preview] : [],
          refusalMessage:
            'Locked table cells were removed from this draft. Click Accept again to apply the remaining unlocked cells.',
        });

        return undefined;
      }

      landAndClose(actionEditor, (tx) => {
        const targets = [...tableDraft].map(([key, draft]) => ({
          draft,
          entry:
            resolveTargetRoot(commandEditor, key)?.root === tx.view.root()
              ? tx.nodes.get(key, { match: ElementApi.isElement })
              : undefined,
        }));
        if (targets.some(({ entry }) => !entry)) return false;
        tx.history.newBatch();
        for (const { draft, entry } of targets) {
          if (entry) {
            tx.nodes.replaceChildren(cloneDeep(draft.children), {
              at: tx.key(entry[0]),
            });
          }
        }
        return true;
      });
      return undefined;
    }
    if (context.store.get('mode') === 'chat') {
      completeDetachedOutput(commandEditor, 'replaceSelection', 'single');
      return undefined;
    }
    const actionEditor = getActionEditor(commandEditor, undefined, {
      useAIAuthor: false,
    });
    landAndClose(actionEditor, (tx) => {
      const output = getActionPreviewSource();
      const blockKey = context.store.get('_blockKey');
      const target = blockKey
        ? tx.nodes.get(blockKey, { match: ElementApi.isElement })
        : undefined;
      if (!target || !output) return false;
      tx.history.newBatch();
      const [node, path] = target;
      const replace =
        node.type === paragraph.schema.type &&
        tx.nodes.isEmpty(node) &&
        !(actionEditor && hasNonWritableAt(actionEditor, path));
      const [anchor, anchorPath] = replace
        ? target
        : resolveInsertionAnchor(editor, tx, target);
      const firstPath = replace ? path : PathApi.next(anchorPath);
      const firstIndex = firstPath.at(-1);
      if (firstIndex === undefined) return false;
      const blocks = cloneDeep(
        replace
          ? isListItem(node)
            ? landAIOutput(editor, tx, fillEmptyListItem(output, node), {
                block: node,
                kind: 'replaced',
              })
            : landAIOutput(editor, tx, output, { kind: 'line', line: target })
          : landAIOutput(editor, tx, output, { block: anchor, kind: 'kept' })
      );
      const placed = placeActionBlocks(
        tx,
        blocks,
        firstPath,
        replace ? [firstIndex] : undefined
      );

      if (!placed) return false;

      let last: NodeKey | Path | undefined;

      if (replace) {
        if (!tx.nodes.replace(placed, { at: path })) return false;
        last = [...firstPath.slice(0, -1), firstIndex + placed.length - 1];
      } else {
        last = tx.blocks.insert(placed, { after: anchorPath })?.at(-1);
        if (!last) return false;
      }

      const end = tx.points.end(last);
      if (end) tx.selection.set(end);
      return true;
    });
    return undefined;
  };
  const completeDetachedOutput = (
    commandEditor: Editor,
    action: 'insertBelow' | 'replaceSelection',
    format: 'all' | 'none' | 'single',
    response?: Element[]
  ) => {
    const land = (tx: AIActionTransaction) => {
      const source = response ?? getActionPreviewSource();

      if (!source) return false;
      const chatSelection = resolveChatSelection();
      if (context.store.get('chatSelection') && !chatSelection) return false;

      if (chatSelection) {
        const [start, end] = RangeApi.edges(chatSelection);
        const block = tx.nodes.block({
          at: action === 'insertBelow' ? end : start,
        });

        if (!block) return false;
        if (action === 'insertBelow') {
          return insertActionBlocks(tx, cloneDeep(source), format, block);
        }

        const blocks = formatAIOutput({
          blocks: cloneDeep(source),
          format,
          schema: editor.read.schema,
          sourceBlock: block[0],
        });

        if (!blocks) return false;
        tx.history.newBatch();

        const whole = wholeTextBlocks(tx, chatSelection, (first) =>
          landAIOutput(editor, tx, blocks, { block: first, kind: 'replaced' })
        );

        if (whole) {
          return replaceActionBlocks(tx, whole.nodes, whole.blocks);
        }

        const landed = landAIOutput(editor, tx, blocks, {
          block: block[0],
          kind: 'kept',
        });
        const openTextBlock = (node: Element | undefined) =>
          node &&
          !tx.schema.isVoid(node) &&
          node.children.every(
            (child) => TextApi.isText(child) || tx.schema.isInline(child)
          )
            ? 1
            : 0;
        const [head, ...rest] = landed;
        const tail =
          head && openTextBlock(head)
            ? placeActionBlocks(tx, rest, PathApi.next(block[1]))
            : rest;

        if (!tail) return false;
        const content = head ? [head, ...tail] : landed;

        return tx.slice.replace(
          ContentSlice.fromJSON({
            content,
            openStart: openTextBlock(content[0]),
            openEnd: openTextBlock(content.at(-1)),
          }),
          { at: chatSelection }
        );
      }

      const selected = getActionChatBlocks(tx);

      if (selected.length === 0) return false;
      const sourceBlock =
        action === 'insertBelow' ? selected.at(-1) : selected[0];

      if (!sourceBlock) return false;
      if (action === 'insertBelow') {
        return insertActionBlocks(tx, cloneDeep(source), format, sourceBlock);
      }

      const blocks = formatAIOutput({
        blocks: cloneDeep(source),
        format: format === 'single' && selected.length > 1 ? 'none' : format,
        schema: editor.read.schema,
        sourceBlock: sourceBlock[0],
      });

      if (!blocks) return false;
      tx.history.newBatch();
      return replaceActionBlocks(
        tx,
        landAIOutput(editor, tx, blocks, {
          block: sourceBlock[0],
          kind: 'replaced',
        }),
        selected
      );
    };

    landAndClose(
      getActionEditor(commandEditor, undefined, { useAIAuthor: false }),
      land
    );
  };

  const show = (commandEditor: Editor, target?: Range) => {
    const result = resetEditor(commandEditor);
    if (result && !reviewSucceeded(result)) return result;
    if (
      !target &&
      commandEditor.read.selection.nodes().length === 0 &&
      commandEditor.read.selection.isCollapsed() &&
      !commandEditor.read.selection.isAtBlockEnd()
    ) {
      const block = commandEditor.read.nodes.block();

      if (block && !commandEditor.read.nodes.isEmpty(block[0])) {
        commandEditor.update.selection.setNodes([block[1]]);
      }
    }
    captureTarget(commandEditor, target);
    aiChatCommandEditors.set(editor, commandEditor);
    context.store.set({ toolName: null });
    context.store.get().chat?.clear();
    context.store.set({ open: true });

    return result;
  };

  return {
    commands: ({ handle }) => [
      handle(editorCommands.insertText, ({ input, state }) => {
        const { trigger, triggerPreviousCharPattern, triggerQuery } =
          context.store.get();
        const selection = state.selection();
        const matches =
          trigger instanceof RegExp
            ? trigger.test(input.text)
            : Array.isArray(trigger)
              ? trigger.includes(input.text)
              : input.text === trigger;

        if (
          !selection ||
          !matches ||
          (triggerQuery && !triggerQuery(context.editor)) ||
          isInputRuleVetoed(context.editor, state)
        ) {
          return false;
        }

        const before = state.points.before(selection);
        const previous = before
          ? state.text.string({ anchor: before, focus: selection.anchor })
          : '';
        const block = state.nodes.block({ mode: 'highest' });

        if (
          !triggerPreviousCharPattern?.test(previous) ||
          !block ||
          !state.nodes.isEmpty(block[0])
        ) {
          return false;
        }

        const key = state.key(block[1]);

        if (!key) return false;

        return state.transaction((tx) => {
          tx.effects.emit(aiChatShowEffect, key);
        });
      }),
    ],
    effectTypes: [aiChatShowEffect],
    on: {
      commit({ commit }) {
        const showEffect = commit.effects.find(
          (effect) => effect.type === aiChatShowEffect
        );
        if (showEffect) {
          const start = editor.read.points.start(showEffect.value);

          show(editor, start && { anchor: start, focus: start });
        }
      },
    },
    api: ({ editor: commandEditor }) => ({
      /**
       * Commit the final draft in one history batch. Refuses a partial or
       * invalid draft and a target that no longer exists.
       */
      accept: () => acceptAIResponse(commandEditor),
      /** Close the session, cancel its request, and discard any unapplied draft. */
      hide: ({ focus = true }: { focus?: boolean } = {}) => {
        let result: AuthoredResult | null | undefined;
        try {
          result = resetEditor(commandEditor, {
            restoreSelection: focus,
          });
        } finally {
          if (!result || reviewSucceeded(result)) hideOptions();
        }
        if (result && !reviewSucceeded(result)) return result;
        if (focus) commandEditor.api.dom.focus();

        return result;
      },
      insertBelow: ({
        format = 'single',
      }: {
        format?: 'all' | 'none' | 'single';
      } = {}) => {
        const response = suggestion?.response;
        if (
          response &&
          context.store.get('_changeId') &&
          (!pendingChange() || !reviewSucceeded(decideCurrentChange('reject')))
        ) {
          return;
        }
        completeDetachedOutput(commandEditor, 'insertBelow', format, response);
      },
      /** Cancel the request, discard its draft, and request a new response. */
      reload: () => {
        const { chat, toolName } = context.store.get();
        const result = decideCurrentChange('reject');
        if (result && !reviewSucceeded(result)) return result;
        cancel();
        suggestion = null;
        suggestionTarget = null;
        previewOwner = null;
        resetPreviewStream();
        context.store.set({
          _blockKey: null,
          _lockedBlockRefs: {},
          _requestId: null,
          previewValue: [],
          refusalMessage: null,
        });
        tableDraft.clear();
        if (!restoreTarget(commandEditor)) return undefined;
        captureTarget(commandEditor);
        aiChatCommandEditors.set(editor, commandEditor);
        const selection =
          commandEditor.read.selection() ?? editor.read.selection();
        const viewNodes = commandEditor.read.selection.nodes();
        const selectedNodePaths = (
          viewNodes.length ? viewNodes : editor.read.selection.nodes()
        ).map(([, path]) => [...path]);
        const requestContext = getRequestContext(
          commandEditor,
          selection ?? null,
          selectedNodePaths
        );

        if (
          toolName === 'edit' &&
          !hasEditableRequestTarget(
            commandEditor,
            selection ?? null,
            selectedNodePaths,
            requestContext
          )
        ) {
          context.store.set({
            refusalMessage:
              'All selected blocks are locked. Unlock a block or insert below instead.',
            streaming: false,
          });

          return result;
        }

        context.store.set({ _requestId: createRequestId() });

        void chat?.regenerate({
          body: {
            ctx: {
              ...requestContext,
              toolName,
            },
          },
        });

        return result;
      },
      replaceSelection: ({
        format = 'single',
      }: {
        format?: 'all' | 'none' | 'single';
      } = {}) => {
        completeDetachedOutput(commandEditor, 'replaceSelection', format);
      },
      /** Cancel the request and discard its draft without publishing it. */
      reset: () => resetEditor(commandEditor),
      /**
       * Publish accumulated output to its request-owned review presentation.
       * A `final` parse (the default) is strict; a response Markdown cannot
       * represent clears the draft.
       */
      setPreview: (
        content: string,
        {
          final = true,
          requestId,
        }: { final?: boolean; requestId?: string | null } = {}
      ) => {
        const state = context.store.get();
        if (requestId !== undefined && requestId !== state._requestId) {
          return undefined;
        }
        if (state.toolName === 'edit' && state.mode === 'chat') {
          if (!final && Object.keys(state._lockedBlockRefs).length > 0) {
            return undefined;
          }

          return applySuggestion(commandEditor, content, { requestId });
        }

        const ownerRequestId = requestId ?? state._requestId;
        const invalidatePreview = () => {
          previewOwner = { final: false, requestId: ownerRequestId };
          resetPreviewStream();
          context.store.set({ previewValue: [] });
        };
        let targetKey = state._blockKey;
        if (!targetKey) {
          const selection = previewAnchor
            ? previewAnchor.resolve()
            : (state.chatSelection ?? commandEditor.read.selection());
          const actionEditor = getActionEditor(commandEditor);
          if ((previewAnchor && !selection) || !actionEditor) {
            invalidatePreview();
            return undefined;
          }
          const target =
            state.chatNodes.length > 0 && !state.chatSelection
              ? actionEditor.read.nodes.get(state.chatNodes[0].nodeKey, {
                  match: ElementApi.isElement,
                })
              : actionEditor.read.nodes.block({
                  ...(selection ? { at: RangeApi.start(selection) } : {}),
                });
          if (!target) {
            invalidatePreview();
            return undefined;
          }
          targetKey = actionEditor.key(target[0]);
          if (
            !previewAnchor &&
            selection &&
            (state.chatSelection || state.chatNodes.length === 0)
          ) {
            captureSelection(actionEditor, selection);
          }
        }
        if (!commandEditor.read.nodes.get(targetKey)) {
          invalidatePreview();
          return undefined;
        }
        if (!content) {
          resetPreviewStream();
          previewOwner = { final, requestId: ownerRequestId };
          context.store.set({
            _blockKey: targetKey,
            previewValue: [],
          });
          return undefined;
        }
        const previous = previewStream;
        const activeStream =
          previous && previous.editor === commandEditor
            ? previous.stream
            : (previous?.stream.reset(), commandEditor.api.markdown.stream());
        const snap = final
          ? (activeStream.source !== content && activeStream.set(content),
            activeStream.finish())
          : activeStream.set(content);

        if (final) {
          resetPreviewStream();
        }
        if (!snap.ok) {
          invalidatePreview();
          return undefined;
        }
        const previewValue = snap.nodes;

        if (
          !previewValue.every((node): node is Element =>
            ElementApi.isElement(node)
          )
        ) {
          invalidatePreview();
          return undefined;
        }
        const reused = previous?.nodes ?? [];

        previewOwner = { final, requestId: ownerRequestId };
        // The store keeps its own copy of each value. Handing back its copy of
        // every block the stream reused keeps that block's identity for readers.
        context.store.set({
          _blockKey: targetKey,
          previewValue: previewValue.map((node, index) =>
            node === reused[index] ? (previous?.stored[index] ?? node) : node
          ),
        });
        if (snap && !final) {
          previewStream = {
            editor: commandEditor,
            nodes: snap.nodes,
            stored: context.store.get('previewValue'),
            stream: activeStream,
          };
        }
        return undefined;
      },
      /** Publish a complete cell response in the current table draft. */
      setTablePreview: (
        { content, ref }: TableCellUpdate,
        { requestId }: { requestId?: string | null } = {}
      ) => {
        if (
          requestId !== undefined &&
          requestId !== context.store.get('_requestId')
        ) {
          return;
        }
        const refs = context.store.get('_tableCellRefs');
        const target = Object.hasOwn(refs, ref) ? refs[ref] : undefined;
        if (!target) return;
        const actionEditor = getActionEditor(commandEditor, target.key);
        if (
          !actionEditor ||
          actionEditor.read.view.root() !==
            getActionEditor(commandEditor)?.read.view.root()
        ) {
          return;
        }
        const cell = actionEditor.read.nodes.get(target.key, {
          match: ElementApi.isElement,
        });
        if (!cell) return;
        if (isAIPathNonWritable(actionEditor, cell[1])) {
          context.store.set({
            refusalMessage:
              'One or more locked table cells were skipped and left unchanged.',
          });

          return;
        }
        const table = actionEditor.read.nodes.above({
          at: cell[1],
          match: (node): node is Element =>
            ElementApi.isElement(node) && node.type === tablePlugin.schema.type,
        });
        if (!table) return;
        const parsed = commandEditor.api.markdown.parseSlice(content);

        if (!parsed.ok) return;
        if (
          !parsed.slice.content.every((node): node is Element =>
            ElementApi.isElement(node)
          )
        ) {
          return;
        }
        tableDraft.set(target.key, {
          children: landAIOutput(
            editor,
            actionEditor.read,
            parsed.slice.content,
            {
              block: cell[0].children.find((node): node is Element =>
                ElementApi.isElement(node)
              ),
              kind: 'replaced',
            }
          ),
        });
        const preview = buildTableDraftPreview(
          actionEditor,
          table[0],
          table[1]
        );
        if (!ElementApi.isElement(preview)) return;
        resetPreviewStream();
        context.store.set({
          _blockKey: actionEditor.key(table[0]),
          previewValue: [preview],
        });
      },
      show: () => show(commandEditor),
      /** Stop the request and publish its current response as the final draft. */
      stop,
      submit: (
        input: string,
        {
          mode,
          options,
          prompt,
          toolName: requestedToolName,
        }: {
          mode?: AIMode;
          options?: ChatRequestOptions;
          prompt?: EditorPrompt;
          toolName?: AIToolName;
        } = {}
      ) => {
        const { chat, open: isOpen, toolName } = context.store.get();
        const nextToolName = requestedToolName ?? toolName ?? null;

        if (!prompt && input.length === 0) return undefined;
        const discarded = decideCurrentChange('reject');
        if (discarded && !reviewSucceeded(discarded)) return discarded;
        // The prompt reads the document without the withdrawn proposal, so it
        // cannot resolve earlier. It can throw, so the old request stops here,
        // and the new id waits for a prompt that exists.
        cancel();
        suggestion = null;
        suggestionTarget = null;
        previewOwner = null;
        resetPreviewStream();
        context.store.set({
          _blockKey: null,
          _lockedBlockRefs: {},
          previewValue: [],
          refusalMessage: null,
        });
        tableDraft.clear();
        if (isOpen && !restoreTarget(commandEditor)) return discarded;

        aiChatCommandEditors.set(editor, commandEditor);
        captureTarget(commandEditor);
        const selection =
          commandEditor.read.selection() ?? editor.read.selection();
        const viewNodes = commandEditor.read.selection.nodes();
        const selectedNodePaths = (
          viewNodes.length ? viewNodes : editor.read.selection.nodes()
        ).map(([, path]) => [...path]);
        const isNodeSelecting = selectedNodePaths.length > 0;
        const nextMode =
          mode ??
          (isNodeSelecting || (selection && RangeApi.isExpanded(selection))
            ? 'chat'
            : 'insert');

        context.store.set({ mode: nextMode, toolName: nextToolName });

        const resolvedPrompt = resolvePrompt(prompt ?? input, {
          editor: commandEditor,
          isNodeSelecting,
          isSelecting: !!selection && RangeApi.isExpanded(selection),
        });
        const promptText =
          prompt === undefined
            ? resolvedPrompt
            : commandEditor
                .plugin(AIChatPlugin)
                .read.resolvePlaceholders(resolvedPrompt, { prompt: input });
        const requestContext = getRequestContext(
          commandEditor,
          selection ?? null,
          selectedNodePaths
        );

        if (
          nextToolName === 'edit' &&
          !hasEditableRequestTarget(
            commandEditor,
            selection ?? null,
            selectedNodePaths,
            requestContext
          )
        ) {
          context.store.set({
            refusalMessage:
              'All selected blocks are locked. Unlock a block or insert below instead.',
            streaming: false,
          });

          return discarded;
        }

        context.store.set({ _requestId: createRequestId() });
        void chat?.sendMessage(promptText, {
          body: {
            ctx: {
              ...requestContext,
              toolName: nextToolName,
            },
          },
          ...options,
        });

        return discarded;
      },
    }),
    read: ({ editor: commandEditor, state }) => ({
      commentRange: (comment: TComment) => {
        const blockRefs = context.store.get('_blockRefs');
        const blockRef = Object.hasOwn(blockRefs, comment.blockRef)
          ? blockRefs[comment.blockRef]
          : undefined;

        if (!blockRef) return undefined;

        const blockEditor = getActionEditor(commandEditor, blockRef.key);
        if (!blockEditor) return undefined;
        const root = blockEditor.read.view.root();
        const chatSelection = context.store.get('chatSelection');
        const isTextSelecting =
          !!chatSelection && RangeApi.isExpanded(chatSelection);
        const selection = isTextSelecting
          ? previewAnchor?.resolve(blockEditor)
          : null;
        if (isTextSelecting && !selection) return undefined;

        const refs = Object.values(blockRefs);
        const firstIndex = refs.indexOf(blockRef);
        const parsed = commandEditor.api.markdown.parseSlice(comment.content);

        if (!parsed.ok) return undefined;
        const nodes = parsed.slice.content;
        const ranges: Range[] = [];
        let previousPath: Path | undefined;

        for (const [index, node] of nodes.entries()) {
          const ref = refs[firstIndex + index];
          if (
            !ref ||
            resolveTargetRoot(commandEditor, ref.key)?.root !== root
          ) {
            return undefined;
          }
          const block = blockEditor.read.nodes.get(ref.key, {
            match: ElementApi.isElement,
          });
          if (!block) return undefined;

          if (previousPath) {
            const after = blockEditor.read.points.after(previousPath);
            const start = blockEditor.read.points.start(block[1]);
            if (!after || !start || !PointApi.equals(after, start)) {
              return undefined;
            }
          }
          previousPath = block[1];

          const segments = [...NodeApi.texts(block[0])].flatMap(
            ([leaf, path]) => {
              const anchor = {
                path: [...block[1], ...path],
                offset: 0,
                ...(root ? { root } : {}),
              };
              const leafRange = {
                anchor,
                focus: { ...anchor, offset: leaf.text.length },
              };
              const selected = selection
                ? RangeApi.intersection(selection, leafRange)
                : leafRange;
              if (!selected || RangeApi.isCollapsed(selected)) return [];
              const [start, end] = RangeApi.edges(selected);
              return [
                {
                  point: start,
                  text: leaf.text.slice(start.offset, end.offset),
                },
              ];
            }
          );

          const span = findQuotedSpan(
            segments.map(({ text }) => text),
            NodeApi.string(node)
          );
          if (!span) return undefined;
          const start = segments[span.start.segment].point;
          const end = segments[span.end.segment].point;
          ranges.push({
            anchor: { ...start, offset: start.offset + span.start.offset },
            focus: { ...end, offset: end.offset + span.end.offset },
          });
        }

        const first = ranges[0];
        const last = ranges.at(-1);

        if (!first || !last) return undefined;

        return { anchor: first.anchor, focus: last.focus };
      },
      insertStart: getInsertStart.bind(null, state),
      markdown: serializeMarkdown.bind(null, commandEditor, state),
      node: (
        options: Omit<EditorNodesOptions<Node>, 'type'> & {
          streaming?: boolean;
        } = {}
      ) => {
        const { streaming = false } = options;
        const blockKey = context.store.get('_blockKey');

        if (!blockKey || (streaming && !context.store.get('streaming'))) {
          return undefined;
        }

        return state.nodes.get(blockKey, { match: ElementApi.isElement });
      },
      prompt: getPrompt.bind(null, state),
      resolvePlaceholders: (
        text: string,
        { prompt }: { prompt?: string } = {}
      ) => {
        let result = text.split('{prompt}').join(prompt ?? '');
        const placeholders: Record<string, MarkdownType> = {
          '{block}': 'block',
          '{editor}': 'editor',
          '{nodeSelection}': 'nodeSelection',
          '{tableCellWithRef}': 'tableCellWithRef',
        };

        Object.entries(placeholders).forEach(([placeholder, type]) => {
          if (result.includes(placeholder)) {
            result = result
              .split(placeholder)
              .join(serializeMarkdown(commandEditor, state, { type }));
          }
        });

        return result;
      },
    }),
    selectors: {
      lastAssistantMessage: (state) =>
        state.chat?.messages.findLast(
          (message) => message.role === 'assistant'
        ),
    },
    activate: ({ onCleanup }) => {
      onCleanup(() => {
        previewAnchor?.release();
        previewAnchor = null;
        resetPreviewStream();
        tableDraft.clear();
      });
    },
  };
});

export type AIChatDefinition = DefinitionOf<typeof AIChatPlugin>;
