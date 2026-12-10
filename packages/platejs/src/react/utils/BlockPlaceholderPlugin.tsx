import {
  createEditorView,
  type Descendant,
  type Element,
  ElementApi,
  hasNonWritableAt,
  isAuthoredPreview,
  NodeApi,
  type NodeKey,
  type Path,
  subscribeSharedEditorViewState,
} from '../../facade';
import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import {
  PLATE_SHELL_CAPABILITY,
  withBuiltInShellAttacher,
} from '../../internal/plugin/plateRuntime';
import type { DefinitionOf } from '../../lib/plugin/PluginDefinition';
import { PLUGINS } from '../../utils';
import type { Editor } from '../editor/Editor';
import type { PliteReactEditor } from '../internal/plite-types';
import type { PlateRenderedAttributeStore } from '../internal/rendered-attributes';
import { definePlugin } from '../plugin/definePlugin';

/** Context passed to {@link BlockPlaceholderResolver} for the active empty block. */
export type BlockPlaceholderContext = {
  /** Root-scoped editor view for the mounted editable holding the active block. */
  editor: Editor;
  /** Empty block element at the collapsed selection. */
  node: Element;
  /** Path of the active empty block within its content root. */
  path: Path;
  /** Element `type` string of the active empty block. */
  type: string;
};

/** Resolves placeholder text for the active empty block, or returns nullish or empty string to hide it. */
export type BlockPlaceholderResolver = (
  context: BlockPlaceholderContext
) => string | null | undefined;

/** Configurable state for {@link BlockPlaceholderPlugin}. */
export type BlockPlaceholderPluginState = {
  /** CSS class applied to the active empty block only while its placeholder shows. */
  className: string | null;
  /** Static text or resolver for the active empty block, or null to disable. */
  placeholder: BlockPlaceholderResolver | string | null;
};

type BlockPlaceholderTarget = Readonly<{
  className?: string;
  nodeKey: NodeKey;
  placeholder: string;
}>;

const hasSingleEmptyTextLeaf = (node: Descendant): boolean => {
  let current: Descendant | undefined = node;

  while (current && ElementApi.isElement(current)) {
    if (current.children.length !== 1) return false;
    current = current.children[0];
  }

  return (
    current !== undefined && NodeApi.isText(current) && current.text === ''
  );
};

const getBlockPlaceholderTarget = (
  queryEditor: Editor,
  viewEditor: PliteReactEditor,
  state: Readonly<BlockPlaceholderPluginState>,
  {
    composing,
    focused,
    hasEditorPlaceholder,
  }: {
    composing: boolean;
    focused: boolean;
    hasEditorPlaceholder: boolean;
  }
): BlockPlaceholderTarget | null => {
  if (
    composing ||
    !focused ||
    !state.placeholder ||
    !viewEditor.read.selection() ||
    viewEditor.read.selection.isExpanded()
  ) {
    return null;
  }

  const entry = viewEditor.read.nodes.block();

  if (!entry) return null;

  const [node, path] = entry;

  if (
    !viewEditor.read.nodes.isEmpty(node) ||
    hasNonWritableAt(viewEditor, path, { root: viewEditor.read.view.root() })
  ) {
    return null;
  }

  if (hasEditorPlaceholder) {
    const children = viewEditor.read.children();
    const firstNode = children[0];

    if (
      children.length === 1 &&
      firstNode &&
      hasSingleEmptyTextLeaf(firstNode)
    ) {
      return null;
    }
  }

  const resolved =
    typeof state.placeholder === 'function'
      ? state.placeholder({ editor: queryEditor, node, path, type: node.type })
      : state.placeholder;

  if (typeof resolved !== 'string' || resolved.length === 0) return null;

  const nodeKey = viewEditor.key(path);

  return nodeKey
    ? {
        className: state.className ?? undefined,
        nodeKey,
        placeholder: resolved,
      }
    : null;
};

const attachBlockPlaceholderPublisher = (
  viewEditor: Editor,
  store: PlateRenderedAttributeStore,
  getHasEditorPlaceholder: () => boolean
): Readonly<{ sync: () => void; stop: () => void }> => {
  const pluginRef = viewEditor.plugin(BlockPlaceholderPlugin);
  const compiledPlugin = getCompiledPlatePlugin(
    viewEditor,
    PLUGINS.blockPlaceholder
  );

  if (!pluginRef.installed || !compiledPlugin) {
    return { stop: () => {}, sync: () => {} };
  }

  const hasAuthored =
    (getPlateRuntime(viewEditor).pluginCache.shellCapabilityMask &
      PLATE_SHELL_CAPABILITY.AUTHORED) !==
    0;
  let queryEditor: Editor | null = null;
  let activeCleanups: Array<() => void> | null = null;

  const resolveQueryEditor = () => {
    if (!queryEditor) {
      const viewRoot = viewEditor.read.view.root();

      queryEditor =
        viewRoot === undefined
          ? viewEditor
          : createEditorView(viewEditor, { root: viewRoot });
    }

    return queryEditor;
  };

  const stopActiveSubscriptions = () => {
    if (!activeCleanups) return;
    for (const stop of activeCleanups) stop();
    activeCleanups = null;
  };

  const publishCurrent = () => {
    const pluginState = pluginRef.store.get();
    const disabled =
      !pluginState.placeholder ||
      isEditOnly(
        viewEditor.read.view.isReadOnly() ||
          (hasAuthored && isAuthoredPreview(viewEditor)),
        compiledPlugin,
        'render'
      );

    if (disabled || !viewEditor.read.view.isFocused()) {
      stopActiveSubscriptions();
      store.clearSource(PLUGINS.blockPlaceholder);

      return;
    }

    if (!activeCleanups) {
      activeCleanups = [
        viewEditor.subscribeCommit((commit) => {
          if (
            commit.selectionChanged ||
            commit.changed.has('document') ||
            commit.changed.has('selection') ||
            commit.changed.has('state')
          ) {
            publishCurrent();
          }
        }),
        subscribeSharedEditorViewState(viewEditor, 'composing', publishCurrent),
      ];
    }

    const target = getBlockPlaceholderTarget(
      resolveQueryEditor(),
      viewEditor,
      pluginState,
      {
        composing: viewEditor.api.dom.isComposing(),
        focused: true,
        hasEditorPlaceholder: getHasEditorPlaceholder(),
      }
    );

    if (!target) {
      store.clearSource(PLUGINS.blockPlaceholder);

      return;
    }

    store.replaceSource(PLUGINS.blockPlaceholder, 0, [
      {
        attributes: {
          className: target.className,
          placeholder: target.placeholder,
        },
        key: target.nodeKey,
      },
    ]);
  };

  const stops: Array<() => void> = [
    pluginRef.store.subscribe(publishCurrent),
    subscribeSharedEditorViewState(viewEditor, 'focused', publishCurrent),
    subscribeSharedEditorViewState(viewEditor, 'readOnly', publishCurrent),
  ];

  if (hasAuthored) {
    stops.push(
      subscribeSharedEditorViewState(viewEditor, 'authored', publishCurrent)
    );
  }

  publishCurrent();

  return {
    stop: () => {
      stopActiveSubscriptions();
      for (const stop of stops) stop();
      store.clearSource(PLUGINS.blockPlaceholder);
    },
    sync: publishCurrent,
  };
};

/** Publishes transient `placeholder` and `className` attributes on the active empty block. */
export const BlockPlaceholderPlugin =
  /* @__PURE__ */
  withBuiltInShellAttacher(
    definePlugin(PLUGINS.blockPlaceholder, {
      initialState: (): BlockPlaceholderPluginState => ({
        className: null,
        placeholder: null,
      }),
      editOnly: true,
    }),
    PLATE_SHELL_CAPABILITY.BLOCK_PLACEHOLDER,
    ({ editor, getHasEditorPlaceholder, setBlockPlaceholderSync, store }) => {
      const handle = attachBlockPlaceholderPublisher(
        editor,
        store,
        getHasEditorPlaceholder
      );

      setBlockPlaceholderSync(handle.sync);

      return () => {
        setBlockPlaceholderSync(null);
        handle.stop();
      };
    }
  );

/** Resolved plugin definition for {@link BlockPlaceholderPlugin}. */
export type BlockPlaceholderDefinition = DefinitionOf<
  typeof BlockPlaceholderPlugin
>;
