import {
  definePlugin,
  type EditorCommit,
  type Plugin,
  type PluginApiFactoryContext,
  type Editor as EditorType,
} from '../..';
import { readMountedRootViewEditors } from '../../core/root-target';
import { DEFAULT_CLIPBOARD_FORMAT_KEY } from '../../internal/clipboard-format-key';
import {
  EDITOR_TO_KEY_TO_ELEMENT,
  EDITOR_TO_USER_MARKS,
  EDITOR_TO_USER_SELECTION,
  IS_NODE_MAP_DIRTY,
} from '../utils/weak-maps';
import {
  clearDOMClipboardFormatKey,
  domCommands,
  getDOMClipboardFormatKey,
  setDOMClipboardFormatKey,
} from './dom-clipboard-runtime';
import {
  createDOMEditorCapability,
  type DOMApi,
  type DOMClipboardApi,
} from './dom-editor';
import { destroyEditorDOMPhaseSchedulerFallback } from './dom-phase-scheduler';

const DOM_ACTIVATION = new WeakMap<EditorType, object>();

const clearUserSelectionRef = (editor: EditorType) => {
  EDITOR_TO_USER_SELECTION.get(editor)?.release();
  EDITOR_TO_USER_SELECTION.delete(editor);
};

const clearUserMarks = (editor: EditorType) => {
  EDITOR_TO_USER_MARKS.delete(editor);
};

const handleDOMCommit = (editor: EditorType, commit: EditorCommit) => {
  if (commit.changed.hasAny('marks')) {
    clearUserMarks(editor);
    readMountedRootViewEditors(editor).forEach(clearUserMarks);
  }

  if (!commit.selectionChanged) return;

  clearUserSelectionRef(editor);
  readMountedRootViewEditors(editor).forEach(clearUserSelectionRef);
};

const handleDOMTransactionChange = (editor: EditorType) => {
  IS_NODE_MAP_DIRTY.set(editor, true);
};

export interface DOMEditorOptions {
  /**
   * Bare `DataTransfer` subtype for Plite's internal fragment payload.
   *
   * Plite writes and reads `application/${clipboardFormatKey}`.
   */
  clipboardFormatKey?: string;
}

export type DOMPluginTypes = {
  api: {
    dom: DOMApi & { clipboard: DOMClipboardApi };
  };
};

type DOMPluginApi = DOMApi & {
  clipboard: DOMClipboardApi;
};

type DOMPluginDefinition = {
  activate: true;
  api: DOMPluginTypes['api']['dom'];
  name: 'dom';
  on: true;
};

/** Editor plugin installed by `dom()`. */
export type DOMPlugin = Plugin<DOMPluginDefinition>;

let defaultDomPlugin: DOMPlugin | null = null;

/** Install DOM clipboard, selection, focus, and node-resolution behavior. */
export function dom(options: DOMEditorOptions = {}): DOMPlugin {
  if (options.clipboardFormatKey === undefined) {
    defaultDomPlugin ??= createDomPlugin({});

    return defaultDomPlugin;
  }

  return createDomPlugin(options);
}

function createDomPlugin(options: DOMEditorOptions): DOMPlugin {
  const createApi = ({ editor }: PluginApiFactoryContext): DOMPluginApi =>
    Object.freeze(createDOMEditorCapability(editor));

  const plugin = definePlugin('dom', {
    activate(context) {
      const { editor } = context;
      const previousActivation = DOM_ACTIVATION.get(editor);
      const previousClipboardFormatKey = getDOMClipboardFormatKey(editor);
      const previousElements = EDITOR_TO_KEY_TO_ELEMENT.get(editor);
      const activation = {};

      DOM_ACTIVATION.set(editor, activation);
      context.onCleanup(({ reason }) => {
        if (DOM_ACTIVATION.get(editor) !== activation) return;

        if (reason === 'rollback') {
          if (previousActivation) {
            DOM_ACTIVATION.set(editor, previousActivation);
          } else {
            DOM_ACTIVATION.delete(editor);
          }
          setDOMClipboardFormatKey(editor, previousClipboardFormatKey);
          if (previousElements) {
            EDITOR_TO_KEY_TO_ELEMENT.set(editor, previousElements);
          } else {
            EDITOR_TO_KEY_TO_ELEMENT.delete(editor);
          }
          return;
        }

        DOM_ACTIVATION.delete(editor);
        destroyEditorDOMPhaseSchedulerFallback(editor);
        clearDOMClipboardFormatKey(editor);
        EDITOR_TO_KEY_TO_ELEMENT.delete(editor);
      });
      setDOMClipboardFormatKey(
        editor,
        options.clipboardFormatKey ?? DEFAULT_CLIPBOARD_FORMAT_KEY
      );
      if (!EDITOR_TO_KEY_TO_ELEMENT.has(editor)) {
        EDITOR_TO_KEY_TO_ELEMENT.set(editor, new WeakMap());
      }
    },
    api: createApi,
    commands: ({ around }) => [
      around(domCommands.insertData, ({ next, state }) => {
        const result = next();

        return result === false
          ? false
          : state.transaction.extend(result, (tx) => {
              tx.tags.add('paste');
            });
      }),
    ],
    on: {
      commit({ commit, editor }) {
        handleDOMCommit(editor, commit);
      },
      transactionChange(context) {
        handleDOMTransactionChange(context.editor);
      },
    },
  });

  return plugin as unknown as DOMPlugin;
}
