import {
  definePlugin,
  domEventFacet,
  editOnlyFacet,
  type Editor,
  InsertText,
  keymap,
  lifecycleFacet,
  type NodeKey,
  override,
  pluginStoreFacet,
  provide,
  type Transaction,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';
import {
  isTransactionTarget,
  resolveEditorFromTarget,
} from '../../core/tx-internal';
import { ensureCopilotController } from './copilotController.internal';
import {
  COPILOT_DEPENDENCIES,
  COPILOT_OPS_PORT,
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

/** Accepts the entire active copilot ghost-text suggestion on `target`. */
export function copilotAccept(
  target: Editor | Transaction
): boolean | undefined {
  const editor = resolveEditorFromTarget(target);
  const ops = getCopilotOps(editor);
  if (!ops) return false;
  if (isTransactionTarget(target)) {
    return ops.accept(editor, target);
  }
  let result: boolean | undefined = false;
  editor.tx((tx) => {
    result = ops.accept(editor, tx);
  });
  return result;
}

/** Accepts the next word of the active copilot ghost-text suggestion on `target`. */
export function copilotAcceptNextWord(
  target: Editor | Transaction
): boolean | undefined {
  const editor = resolveEditorFromTarget(target);
  const ops = getCopilotOps(editor);
  if (!ops) return false;
  if (isTransactionTarget(target)) {
    return ops.acceptNextWord(editor, target);
  }
  let result: boolean | undefined = false;
  editor.tx((tx) => {
    result = ops.acceptNextWord(editor, tx);
  });
  return result;
}

/** Rejects and clears the active copilot ghost-text suggestion on `target`. */
export function copilotReject(
  target: Editor | Transaction
): boolean | undefined {
  const editor = resolveEditorFromTarget(target);
  const ops = getCopilotOps(editor);
  if (!ops) return false;
  if (isTransactionTarget(target)) {
    return ops.reject(editor, target);
  }
  let result: boolean | undefined = false;
  editor.tx((tx) => {
    result = ops.reject(editor, tx);
  });
  return result;
}

/** Sets a copilot inline suggestion tail for the active or specified block on `target`. */
export function copilotSetBlockSuggestion(
  target: Editor | Transaction,
  options: { readonly key?: NodeKey | null; readonly text: string }
): void {
  const editor = resolveEditorFromTarget(target);
  const ops = getCopilotOps(editor);
  if (!ops) return;
  if (isTransactionTarget(target)) {
    ops.setBlockSuggestion(editor, target, options);
    return;
  }
  editor.tx((tx) => {
    ops.setBlockSuggestion(editor, tx, options);
  });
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

/**
 * Headless plugin for inline ghost-text completions backed by `SpeculativeLane`,
 * streaming inline Markdown parsing, parsed-node word acceptance, mark-aware
 * type-ahead, and visibility-filtered FIM prompts.
 */
export const BaseCopilotPlugin =
  /*#__PURE__*/
  definePlugin({
    build: ({ options }) => {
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
      return [
        provide(pluginStoreFacet, {
          initialState: initialCopilotState,
          key: 'copilot',
        }),
        provide(editOnlyFacet, {
          key: 'copilot',
          policy: { handlers: false },
        }),
        keymap('copilot', resolvedShortcuts),
        provide(lifecycleFacet, {
          key: 'copilot',
          mount: ({ editor }) => {
            const ctrl = ensureCopilotController(editor);
            const session = getRawSession(editor) as {
              readonly registerPort?: <T>(token: unknown, impl: T) => void;
              readonly unregisterPort?: <T>(
                token: unknown,
                expectedImpl?: T
              ) => void;
            };
            const registeredPort = !editor.getPort(COPILOT_OPS_PORT);
            if (registeredPort) {
              session.registerPort?.(COPILOT_OPS_PORT, ctrl.ops);
            }
            return () => {
              if (registeredPort) {
                session.unregisterPort?.(COPILOT_OPS_PORT, ctrl.ops);
              }
              ctrl.dispose();
            };
          },
          onCommit: ({ commit, editor }) => {
            ensureCopilotController(editor).onCommit(commit);
          },
        }),
        provide(domEventFacet, {
          on: {
            blur: ({ editor }: { readonly editor: Editor }) => {
              ensureCopilotController(editor).onBlur();
            },
            mouseDownCapture: ({ editor }: { readonly editor: Editor }) => {
              ensureCopilotController(editor).onMouseDown();
            },
          },
          pluginKey: 'copilot',
        }),
        override(InsertText, (ctx) => {
          const editor = resolveEditorFromTarget(ctx.tx);
          return editor
            ? ensureCopilotController(editor).onInsertText(ctx)
            : ctx.next();
        }),
      ];
    },
    key: 'copilot',
    options: {
      shortcuts: undefined as
        | Readonly<Record<string, CopilotShortcutValue>>
        | undefined,
    },
    requires: COPILOT_DEPENDENCIES,
  });
