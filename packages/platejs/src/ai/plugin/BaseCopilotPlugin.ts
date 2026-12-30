import {
  definePlugin,
  type Editor,
  editorOf,
  InsertText,
  keymap,
  lifecycleFacet,
  type NodeKey,
  override,
  pluginStoreFacet,
  provide,
  type Transaction,
} from '../../core';
import { isTx } from './aiTree.internal';
import { ensureCopilotController } from './copilotController.internal';
import {
  type BaseCopilotPluginState,
  COPILOT_DEPENDENCIES,
  COPILOT_SKIP_ABORT_TAG,
  COPILOT_STOP_STREAM_TAG,
  getCopilotOps,
  initialCopilotState,
} from './copilotTypes.internal';

export type {
  CopilotCompleteContext,
  CopilotCompleteOptions,
  CopilotCompletionResult,
} from './copilotTypes.internal';

/** Aborts any in-flight copilot completion request and cancels pending triggers on `editor`. */
export function copilotStop(editor: Editor): void {
  getCopilotOps(editor)?.stop();
}

/** Triggers a copilot ghost-text completion request at the current selection on `editor`. */
export function copilotTriggerSuggestion(
  editor: Editor
): Promise<boolean | undefined> | void {
  return getCopilotOps(editor)?.triggerSuggestion(editor);
}

function runCopilotCommand(
  target: Editor | Transaction,
  command: 'accept' | 'acceptNextWord' | 'reject'
): boolean | undefined {
  const editor = editorOf(target);
  const ops = getCopilotOps(editor);
  if (!ops) return false;
  if (isTx(target)) {
    return ops[command](editor, target);
  }
  let result: boolean | undefined = false;
  editor.update(
    (tx) => {
      result = ops[command](editor, tx);
    },
    {
      merge: false,
      tags:
        command === 'accept'
          ? [COPILOT_STOP_STREAM_TAG, COPILOT_SKIP_ABORT_TAG]
          : [COPILOT_SKIP_ABORT_TAG],
    }
  );
  return result;
}

/** Accepts the entire active copilot ghost-text suggestion on `target`. */
export function copilotAccept(
  target: Editor | Transaction
): boolean | undefined {
  return runCopilotCommand(target, 'accept');
}

/** Accepts the next word of the active copilot ghost-text suggestion on `target`. */
export function copilotAcceptNextWord(
  target: Editor | Transaction
): boolean | undefined {
  return runCopilotCommand(target, 'acceptNextWord');
}

/** Rejects and clears the active copilot ghost-text suggestion on `target`. */
export function copilotReject(
  target: Editor | Transaction
): boolean | undefined {
  return runCopilotCommand(target, 'reject');
}

/** Sets a copilot inline suggestion tail for the active or specified block on `target`. */
export function copilotSetBlockSuggestion(
  target: Editor | Transaction,
  options: { readonly key?: NodeKey | null; readonly text: string }
): void {
  const editor = editorOf(target);
  const ops = getCopilotOps(editor);
  if (!ops) return;
  if (isTx(target)) {
    ops.setBlockSuggestion(editor, target, options);
    return;
  }
  editor.update(
    (tx) => {
      ops.setBlockSuggestion(editor, tx, options);
    },
    { save: false, tags: [COPILOT_SKIP_ABORT_TAG] }
  );
}

type CopilotShortcutBinding = {
  readonly handler?: (ctx: {
    readonly editor: Editor;
    readonly event?: unknown;
  }) => boolean | void;
  readonly keys?: string | readonly string[] | null;
  readonly priority?: number;
  readonly readOnly?: boolean;
};

type CopilotShortcutValue = CopilotShortcutBinding | null;

const COPILOT_DEFAULT_HANDLERS: Readonly<
  Record<string, (ctx: { readonly editor: Editor }) => boolean | void>
> = {
  accept: ({ editor }) => copilotAccept(editor) !== false,
  acceptNextWord: ({ editor }) => copilotAcceptNextWord(editor) !== false,
  reject: ({ editor }) => copilotReject(editor) !== false,
  triggerSuggestion: ({ editor }) => {
    void copilotTriggerSuggestion(editor);
    return true;
  },
};

export type BaseCopilotPluginOptions = {
  readonly initialState?: Partial<BaseCopilotPluginState> | undefined;
  readonly shortcuts?:
    | Readonly<Record<string, CopilotShortcutValue>>
    | undefined;
};

/** Builds the shared headless copilot plugin nodes for `BaseCopilotPlugin` and `CopilotPlugin`. */
export const buildBaseCopilotNodes = (options: BaseCopilotPluginOptions) => {
  const resolvedShortcuts: Record<
    string,
    {
      readonly handler: (ctx: {
        readonly editor: Editor;
        readonly event?: unknown;
      }) => boolean | void;
      readonly keys: string | readonly string[];
      readonly priority?: number;
      readonly readOnly?: boolean;
    }
  > = {
    accept: {
      handler: ({ editor }) => copilotAccept(editor) !== false,
      keys: 'tab',
      priority: 20,
    },
    reject: {
      handler: ({ editor }) => copilotReject(editor) !== false,
      keys: 'escape',
    },
  };
  if (options.shortcuts) {
    for (const [name, entry] of Object.entries(options.shortcuts)) {
      if (entry === null || entry.keys === null) {
        delete resolvedShortcuts[name];
        continue;
      }
      const prev = resolvedShortcuts[name];
      const handler =
        entry.handler ?? prev?.handler ?? COPILOT_DEFAULT_HANDLERS[name];
      const keys = entry.keys ?? prev?.keys;
      if (typeof handler === 'function' && keys) {
        resolvedShortcuts[name] = {
          handler,
          keys,
          ...(entry.priority !== undefined
            ? { priority: entry.priority }
            : prev?.priority !== undefined
              ? { priority: prev.priority }
              : {}),
          ...(entry.readOnly !== undefined
            ? { readOnly: entry.readOnly }
            : prev?.readOnly !== undefined
              ? { readOnly: prev.readOnly }
              : {}),
        };
      }
    }
  }
  const mergedInitialState: BaseCopilotPluginState = options.initialState
    ? { ...initialCopilotState, ...options.initialState }
    : initialCopilotState;
  return [
    ...COPILOT_DEPENDENCIES,
    provide(pluginStoreFacet, {
      initialState: mergedInitialState,
      key: 'copilot',
    }),
    keymap('copilot', resolvedShortcuts),
    provide(lifecycleFacet, {
      key: 'copilot',
      mount: ({ editor }) => {
        const ctrl = ensureCopilotController(editor);
        const unsub = editor.subscribe((receipt) => {
          ctrl.onCommit(receipt);
        });
        return () => {
          unsub();
          ctrl.dispose();
        };
      },
    }),
    ...override(InsertText, (ctx) => {
      const editor = editorOf(ctx.tx);
      return ensureCopilotController(editor).onInsertText(ctx);
    }),
  ];
};

/**
 * Headless plugin for inline ghost-text completions backed by `SpeculativeLane`,
 * streaming inline Markdown parsing, parsed-node word acceptance, mark-aware
 * type-ahead, and visibility-filtered FIM prompts.
 */
export const BaseCopilotPlugin =
  /*#__PURE__*/
  definePlugin({
    build: ({ options }) => buildBaseCopilotNodes(options),
    key: 'copilot',
    options: {
      initialState: undefined as Partial<BaseCopilotPluginState> | undefined,
      shortcuts: undefined as
        | Readonly<Record<string, CopilotShortcutValue>>
        | undefined,
    },
  });
