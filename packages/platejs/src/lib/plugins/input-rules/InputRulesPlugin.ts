import { domCommands } from '../../../dom/plite-dom.internal';
import {
  attachTransactionSpecAfterCommit,
  type DocumentChange,
  type Editor as RuntimeEditor,
  type EditorCommit,
  type EditorDocumentValue,
  type EditorStateView,
  editorCommands,
  getActiveCommandEditor,
  getUpdateStartValue,
  type NamedRootKey,
  type NodeSelection,
  type NodeTarget,
  PointApi,
  RangeApi,
  readEditorCommitHistoryEntry,
  reportEditorLifecycleError,
  runEditorObserver,
  type Selection,
  SelectionApi,
} from '../../../facade';
import { getPlateRuntime } from '../../../internal/plugin/compilePlateModel';
import { getPlateStateViewEditor } from '../../../internal/plugin/stateViewEditor.internal';
import { type AnyBasePlugin, definePlugin } from '../../plugin';
import { createPlatePluginPortal } from '../../plugin/createPluginContext.internal';
import { DOMPlugin } from '../dom/DOMPlugin';
import { isPlainTextPasteTarget } from '../dom/isPlainTextPasteTarget.internal';
import {
  createInputRuleDecline,
  createInputRuleContinuation,
  isInputRuleDecline,
  isInputRuleContinuation,
} from './inputRuleContinuation.internal';
import type { ResolvedInputRulesMeta } from './inputRules.internal';
import {
  isInputRuleVetoed,
  registerInputRuleReadEditor,
} from './inputRuleVeto.internal';
import type {
  InsertBreakInputRuleContext,
  InsertBreakInputRuleReadContext,
  InsertDataInputRuleContext,
  InsertDataInputRuleReadContext,
  InputRuleEditor,
  InsertTextInputRuleContext,
  InsertTextInputRuleReadContext,
  SelectionInputRuleContext,
} from './types';

const insertsAtCaret = (
  at: NodeSelection | NodeTarget | undefined,
  selection: ReturnType<EditorStateView['selection']>
) =>
  !at ||
  (!!selection &&
    (RangeApi.isRange(at)
      ? RangeApi.equals(at, selection)
      : PointApi.isPoint(at) &&
        RangeApi.isCollapsed(selection) &&
        PointApi.equals(at, selection.anchor)));

const INPUT_RULE_TAG = 'input-rule';

// Peers get a follow-up commit exactly when they got the paste's.
const PEER_SKIPPED_TAGS = new Set(['collaboration', 'skip-collab']);

type FollowUpRule = Extract<
  ResolvedInputRulesMeta['insertData'][number],
  { followUp: (...args: never[]) => unknown }
>;

const followUpRuleCache = new WeakMap<
  ResolvedInputRulesMeta['insertData'],
  readonly FollowUpRule[]
>();

const followUpRulesOf = (rules: ResolvedInputRulesMeta['insertData']) => {
  let followUps = followUpRuleCache.get(rules);

  if (!followUps) {
    followUps = rules.filter(
      (rule): rule is FollowUpRule => rule.followUp !== undefined
    );
    followUpRuleCache.set(rules, followUps);
  }

  return followUps;
};

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  (typeof value === 'object' || typeof value === 'function') &&
  value !== null &&
  typeof (value as { then?: unknown }).then === 'function';

const invalidApplyResult = () =>
  new Error(
    'An input rule must return undefined or the result of next(...) or decline().'
  );

const equalPlainValue = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => equalPlainValue(item, right[index]))
    );
  }
  if (
    typeof left !== 'object' ||
    left === null ||
    typeof right !== 'object' ||
    right === null
  ) {
    return false;
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);

  return (
    keys.length === Object.keys(rightRecord).length &&
    keys.every(
      (key) =>
        Object.hasOwn(rightRecord, key) &&
        equalPlainValue(leftRecord[key], rightRecord[key])
    )
  );
};

const hasPriorUpdateMutations = (
  state: Pick<EditorStateView, 'value'>,
  updateStart: EditorDocumentValue | undefined
): boolean => {
  if (!updateStart) return false;

  const current = state.value();

  if (!equalPlainValue(current.children, updateStart.children)) return true;

  return !equalPlainValue(current.roots ?? {}, updateStart.roots ?? {});
};

const toModelSelection = (
  selection: Selection,
  viewRoot: NamedRootKey | undefined
): Selection => {
  if (!selection || !viewRoot || SelectionApi.root(selection)) return selection;
  if (SelectionApi.isRecord(selection)) {
    return selection;
  }
  if (SelectionApi.isNode(selection) || SelectionApi.isGrid(selection)) {
    return { ...selection, root: viewRoot };
  }
  if (SelectionApi.isMultiRange(selection)) {
    return SelectionApi.multiRange(
      selection.ranges.map((range) => ({
        anchor: { ...range.anchor, root: viewRoot },
        focus: { ...range.focus, root: viewRoot },
      })) as unknown as readonly [
        (typeof selection.ranges)[number],
        ...Array<(typeof selection.ranges)[number]>,
      ],
      { primaryIndex: selection.primaryIndex }
    );
  }

  return {
    ...selection,
    anchor: { ...selection.anchor, root: viewRoot },
    focus: { ...selection.focus, root: viewRoot },
  };
};

type InputRulesEditorState = {
  dispatchToken: number;
  lastCommit: EditorCommit | undefined;
  pendingPostRule:
    | {
        checked: boolean;
        expectedAfter: EditorDocumentValue;
        matched: boolean;
        token: number;
      }
    | undefined;
  revertible:
    | {
        afterChildren: unknown;
        inverse: DocumentChange;
        root: NamedRootKey | undefined;
        selection: Selection;
        selectionAfter: Selection;
        text: string;
        view: RuntimeEditor;
      }
    | undefined;
};

const INPUT_RULES_STATE = new WeakMap<object, InputRulesEditorState>();

const getInputRulesState = (editor: object): InputRulesEditorState => {
  let entry = INPUT_RULES_STATE.get(editor);

  if (!entry) {
    entry = {
      dispatchToken: 0,
      lastCommit: undefined,
      pendingPostRule: undefined,
      revertible: undefined,
    };
    INPUT_RULES_STATE.set(editor, entry);
  }

  return entry;
};

const refuseThenable = (
  editor: RuntimeEditor,
  value: PromiseLike<unknown>,
  pluginName: string,
  message: string
): never => {
  void new Promise<unknown>((resolve) => {
    resolve(value);
  }).then(undefined, (error: unknown) =>
    reportEditorLifecycleError(
      Object.freeze({
        cause: error,
        editor,
        phase: 'after-commit',
        pluginName,
      })
    )
  );

  throw new Error(message);
};

const createCachedGetter = <TValue>(compute: () => TValue) => {
  let hasValue = false;
  let value: TValue;

  return () => {
    if (!hasValue) {
      value = compute();
      hasValue = true;
    }

    return value;
  };
};

const createReadEditor = (
  editor: RuntimeEditor,
  state: EditorStateView
): InputRuleEditor => {
  const portals = new Map<object | string, unknown>();

  const plugin: InputRuleEditor['plugin'] = ((reference: object | string) => {
    const cached = portals.get(reference);

    if (cached) return cached;

    const portal = (
      typeof reference === 'string'
        ? (
            createPlatePluginPortal as unknown as (
              target: unknown,
              ref: string
            ) => unknown
          )(editor, reference)
        : (editor.plugin as (ref: unknown) => unknown)(reference)
    ) as Readonly<{
      api: unknown;
      installed: boolean;
      schema?: unknown;
      selectors?: unknown;
      store?: { get: (...args: unknown[]) => unknown };
    }>;
    const name =
      typeof reference === 'string'
        ? reference
        : (reference as { name: string }).name;
    const store = Object.freeze({
      get: (...args: unknown[]) => {
        const pluginStore = portal.store;

        if (!pluginStore) return undefined;

        return Reflect.apply(pluginStore.get, pluginStore, args);
      },
    });
    const value = Object.freeze(
      Object.defineProperties(
        {},
        {
          api: { enumerable: true, get: () => portal.api },
          installed: { enumerable: true, get: () => portal.installed },
          name: { enumerable: true, value: name },
          read: {
            enumerable: true,
            get: () => {
              if (!portal.installed) {
                throw new Error(`Plate plugin "${name}" is not installed.`);
              }

              return Reflect.get(state, name) ?? {};
            },
          },
          schema: { enumerable: true, get: () => portal.schema },
          selectors: { enumerable: true, get: () => portal.selectors },
          store: { enumerable: true, value: store },
        }
      )
    );

    portals.set(reference, value);

    return value;
  }) as InputRuleEditor['plugin'];

  const readEditor = {
    key: state.key,
    plugin,
    read: state,
  } as unknown as InputRuleEditor;

  registerInputRuleReadEditor(readEditor, editor);

  return readEditor;
};

const createSelectionContext = ({
  editor,
  state,
}: {
  editor: RuntimeEditor;
  state: Pick<
    EditorStateView,
    'nodes' | 'points' | 'schema' | 'selection' | 'text'
  >;
}): Omit<SelectionInputRuleContext, 'plugin'> => {
  const selection = state.selection();
  const isCollapsed = !!selection && state.selection.isCollapsed();
  const getBlockEntry = createCachedGetter(() =>
    selection
      ? state.nodes.block({
          at: selection.focus,
        })
      : undefined
  );
  const getBlockStartRange = createCachedGetter(() => {
    const blockEntry = getBlockEntry();

    if (!selection || !blockEntry) return undefined;

    const anchor = state.points.start(blockEntry[0]);

    if (!anchor) return undefined;

    return {
      anchor,
      focus: RangeApi.start(selection),
    };
  });
  const getBlockStartText = createCachedGetter(() => {
    const range = getBlockStartRange();

    return range ? state.text.string(range) : undefined;
  });
  const getCharAfter = createCachedGetter(() => {
    if (!selection || !isCollapsed) return undefined;

    const afterPoint = state.points.after(selection, {
      distance: 1,
      unit: 'character',
    });

    return afterPoint
      ? state.text.string({
          anchor: selection.anchor,
          focus: afterPoint,
        }) || undefined
      : undefined;
  });
  const getCharBefore = createCachedGetter(() => {
    if (!selection || !isCollapsed) return undefined;

    const beforePoint = state.points.before(selection, {
      distance: 1,
      unit: 'character',
    });

    return beforePoint
      ? state.text.string({
          anchor: beforePoint,
          focus: selection.anchor,
        }) || undefined
      : undefined;
  });

  return {
    editor: createReadEditor(editor, state as EditorStateView),
    getBlockEntry,
    getBlockStartRange,
    getBlockStartText,
    getCharAfter,
    getCharBefore,
    isCollapsed,
  };
};

const verifyPendingPostRule = (
  editor: object,
  currentValue: EditorDocumentValue
) => {
  const ruleState = INPUT_RULES_STATE.get(editor);

  if (
    !ruleState?.pendingPostRule ||
    ruleState.pendingPostRule.checked ||
    ruleState.pendingPostRule.token !== ruleState.dispatchToken
  ) {
    return;
  }

  ruleState.pendingPostRule.checked = true;
  ruleState.pendingPostRule.matched =
    equalPlainValue(
      currentValue.children,
      ruleState.pendingPostRule.expectedAfter.children
    ) &&
    equalPlainValue(
      currentValue.roots ?? {},
      ruleState.pendingPostRule.expectedAfter.roots ?? {}
    );
};

export const InputRulesPlugin = definePlugin('inputRules', {
  editOnly: true,
}).extend({
  corrections: [
    {
      event: 'children',
      query: 'root',
      correct({ editor, tx }) {
        verifyPendingPostRule(editor, tx.value());
      },
    },
    {
      event: 'content',
      query: 'root',
      correct({ editor, tx }) {
        verifyPendingPostRule(editor, tx.value());
      },
    },
  ],
  on: {
    commit: ({ commit, editor }) => {
      const ruleState = INPUT_RULES_STATE.get(editor);

      if (
        ruleState &&
        (commit.changed.hasAny('document') || commit.selectionChanged)
      ) {
        ruleState.lastCommit = commit;
        ruleState.revertible = undefined;
      }
    },
  },
  commands: ({ around }) => [
    around(editorCommands.delete, ({ input, state, next }) => {
      const editor = getPlateStateViewEditor(state) as RuntimeEditor;
      const ruleState = getInputRulesState(editor);

      ruleState.dispatchToken += 1;

      const rule = ruleState.revertible;
      const activeView = rule ? getActiveCommandEditor() : undefined;
      const currentSelection = rule ? state.selection.value() : null;
      const activeRoot = activeView
        ? (activeView.read.view.root() ?? SelectionApi.root(currentSelection))
        : undefined;

      if (
        !rule?.selection ||
        !activeView ||
        activeView !== rule.view ||
        activeRoot !== rule.root ||
        state.children() !== rule.afterChildren ||
        !SelectionApi.equals(currentSelection, rule.selectionAfter) ||
        input.direction !== 'backward' ||
        input.unit !== 'character' ||
        !state.selection.isCollapsed()
      ) {
        return next();
      }

      return state.transaction((tx) => {
        tx.changes.apply(rule.inverse);
        tx.selection.set(rule.selection);
        tx.text.insert(rule.text);
      });
    }),
    around(domCommands.insertData, ({ input, state, next }) => {
      const editor = getPlateStateViewEditor(state) as RuntimeEditor;
      const ruleState = getInputRulesState(editor);

      ruleState.dispatchToken += 1;

      const rules = getPlateRuntime(editor).inputRules.insertData;

      const firstRule = rules[0];

      if (
        !firstRule ||
        SelectionApi.isMultiRange(state.selection.value()) ||
        isInputRuleVetoed(editor, state, { includeMarks: false }) ||
        isPlainTextPasteTarget(state) ||
        (editor.plugin(DOMPlugin).installed &&
          editor.plugin(DOMPlugin).api.clipboard.readSlice(input).kind ===
            'slice')
      ) {
        return next();
      }

      const dataTypes = new Set(input.types);
      const selectionContext = createSelectionContext({ editor, state });
      const context = {
        cause: 'insertData',
        data: input,
        plugin: firstRule.plugin,
        text: input.getData('text/plain') || null,
        ...selectionContext,
      } satisfies InsertDataInputRuleReadContext;
      type Rule = (typeof rules)[number];
      const resolveRule = (
        rule: Rule,
        ruleContext: InsertDataInputRuleReadContext
      ) => {
        const { enabled } = rule;

        if (typeof enabled === 'function' && !enabled(ruleContext)) {
          return undefined;
        }
        if (
          rule.mimeTypes?.length &&
          !rule.mimeTypes.some((type) => {
            if (type === 'Files') return (input.files?.length ?? 0) > 0;
            if (dataTypes.has(type)) return true;

            try {
              return !!input.getData(type);
            } catch {
              return false;
            }
          })
        ) {
          return undefined;
        }

        const { resolve } = rule;

        return typeof resolve === 'function' ? resolve(ruleContext) : true;
      };
      let accepted:
        | { apply: NonNullable<Rule['apply']>; match: unknown; rule: Rule }
        | undefined;

      const livePlugins = getPlateRuntime(editor).plugins;
      const resolveLivePlugin = (rulePlugin: AnyBasePlugin) =>
        livePlugins[rulePlugin.name] ?? rulePlugin;

      for (const rule of rules) {
        const { apply } = rule;

        if (!apply) continue;

        context.plugin = resolveLivePlugin(rule.plugin);

        const match = resolveRule(rule, context);

        if (match === undefined) continue;

        accepted = { apply, match, rule };
        break;
      }

      let following: { match: unknown; rule: FollowUpRule } | undefined;

      for (const rule of followUpRulesOf(rules)) {
        const match = resolveRule(rule, {
          ...context,
          plugin: resolveLivePlugin(rule.plugin),
        });

        if (match === undefined) continue;
        if (isThenable(match)) {
          refuseThenable(
            editor,
            match,
            rule.plugin.name,
            'An input rule follow-up must resolve synchronously.'
          );
        }

        following = { match, rule };
        break;
      }

      const pastingView = following ? getActiveCommandEditor() : undefined;
      const followed = (result: ReturnType<typeof next>) => {
        if (
          !following ||
          !pastingView ||
          result === false ||
          result.changes.empty
        ) {
          return result;
        }

        const { match, rule } = following;

        return attachTransactionSpecAfterCommit(result, ({ commit }) => {
          const replacedSelection = commit.tags.includes('replace-range');
          const changedViewRoot = commit.changed.has(
            'document',
            pastingView.read.view.root()
          );

          if (
            !readEditorCommitHistoryEntry(editor, commit) ||
            commit.tags.some((tag) => PEER_SKIPPED_TAGS.has(tag)) ||
            replacedSelection ||
            !changedViewRoot ||
            pastingView.read.view.isReadOnly()
          ) {
            return;
          }

          runEditorObserver(
            editor,
            'after-commit',
            () => {
              pastingView.update({ tags: ['history-isolate'] }, (tx) => {
                const followUp: (
                  context: { tx: unknown },
                  match: unknown
                ) => unknown = rule.followUp;
                const returned = followUp.call(rule, { tx }, match);

                if (isThenable(returned)) {
                  refuseThenable(
                    editor,
                    returned,
                    rule.plugin.name,
                    'An input rule follow-up must be synchronous.'
                  );
                }
              });
            },
            rule.plugin.name
          );
        });
      };
      if (!accepted) return followed(next());

      let outcome: unknown;
      const prefix = state.transaction((tx) => {
        let continued = false;
        const ruleNext: InsertDataInputRuleContext['next'] = (data) => {
          if (continued) {
            throw new Error(
              'An input rule cannot continue insertData more than once.'
            );
          }

          continued = true;

          return createInputRuleContinuation(data);
        };

        outcome = accepted.apply.call(
          accepted.rule,
          {
            ...context,
            decline: createInputRuleDecline,
            next: ruleNext,
            plugin: resolveLivePlugin(accepted.rule.plugin),
            tx,
          },
          accepted.match
        );

        if (
          outcome !== undefined &&
          !isInputRuleContinuation(outcome) &&
          !isInputRuleDecline(outcome)
        ) {
          throw invalidApplyResult();
        }
      });

      if (outcome === undefined) return followed(prefix);
      if (isInputRuleDecline(outcome)) return followed(next());

      const continuation = outcome as ReturnType<
        InsertDataInputRuleContext['next']
      >;

      return followed(
        continuation.input === undefined
          ? next.after(prefix)
          : next.after(prefix, continuation.input)
      );
    }),
    around(editorCommands.insertBreak, ({ state, next }) => {
      const editor = getPlateStateViewEditor(state) as RuntimeEditor;
      const ruleState = getInputRulesState(editor);

      ruleState.dispatchToken += 1;

      const rules = getPlateRuntime(editor).inputRules.insertBreak;

      const firstRule = rules[0];

      if (!firstRule || isInputRuleVetoed(editor, state)) return next();

      const selectionContext = createSelectionContext({ editor, state });
      const livePlugins = getPlateRuntime(editor).plugins;
      const context = {
        cause: 'insertBreak',
        plugin: livePlugins[firstRule.plugin.name] ?? firstRule.plugin,
        ...selectionContext,
      } satisfies InsertBreakInputRuleReadContext;
      let accepted:
        | {
            context: InsertBreakInputRuleReadContext;
            match: unknown;
            rule: (typeof rules)[number];
          }
        | undefined;

      for (const rule of rules) {
        context.plugin = livePlugins[rule.plugin.name] ?? rule.plugin;

        const { enabled } = rule;

        if (typeof enabled === 'function' && !enabled(context)) {
          continue;
        }

        const { resolve } = rule;
        const match = typeof resolve === 'function' ? resolve(context) : true;

        if (match === undefined) continue;

        accepted = { context, match, rule };
        break;
      }

      if (!accepted) return next();

      let outcome: unknown;
      const prefix = state.transaction((tx) => {
        let continued = false;
        const ruleNext: InsertBreakInputRuleContext['next'] = () => {
          if (continued) {
            throw new Error(
              'An input rule cannot continue insertBreak more than once.'
            );
          }

          continued = true;

          return createInputRuleContinuation(undefined);
        };

        outcome = accepted.rule.apply(
          {
            ...accepted.context,
            decline: createInputRuleDecline,
            next: ruleNext,
            tx,
          },
          accepted.match
        );

        if (
          outcome !== undefined &&
          !isInputRuleContinuation(outcome) &&
          !isInputRuleDecline(outcome)
        ) {
          throw invalidApplyResult();
        }
      });

      if (outcome === undefined) return prefix;
      if (isInputRuleDecline(outcome)) return next();

      return next.after(prefix);
    }),
    around(editorCommands.insertText, ({ input, state, next }) => {
      const editor = getPlateStateViewEditor(state) as RuntimeEditor;
      const ruleState = getInputRulesState(editor);

      ruleState.dispatchToken += 1;

      const rules =
        getPlateRuntime(editor).inputRules.insertText.byTrigger[input.text] ??
        [];
      const firstRule = rules[0];

      if (
        !firstRule ||
        !insertsAtCaret(input.options?.at, state.selection()) ||
        isInputRuleVetoed(editor, state)
      ) {
        return next();
      }

      const selectionContext = createSelectionContext({ editor, state });
      const context = {
        cause: 'insertText',
        options: input.options,
        plugin:
          getPlateRuntime(editor).plugins[firstRule.plugin.name] ??
          firstRule.plugin,
        text: input.text,
        ...selectionContext,
      } satisfies InsertTextInputRuleReadContext;
      let accepted:
        | {
            context: InsertTextInputRuleReadContext;
            match: unknown;
            rule: (typeof rules)[number];
          }
        | undefined;
      const livePlugins = getPlateRuntime(editor).plugins;

      for (const rule of rules) {
        context.plugin = livePlugins[rule.plugin.name] ?? rule.plugin;

        const { enabled } = rule;

        if (typeof enabled === 'function' && !enabled(context)) {
          continue;
        }

        const { resolve } = rule;
        const match = typeof resolve === 'function' ? resolve(context) : true;

        if (match === undefined) continue;

        accepted = { context, match, rule };
        break;
      }

      if (!accepted) return next();

      let outcome: unknown;
      const prefix = state.transaction((tx) => {
        let continued = false;
        const ruleNext: InsertTextInputRuleContext['next'] = (
          text,
          options
        ) => {
          if (continued) {
            throw new Error(
              'An input rule cannot continue insertText more than once.'
            );
          }

          continued = true;

          return createInputRuleContinuation(
            text === undefined ? undefined : { options, text }
          );
        };

        outcome = accepted.rule.apply(
          {
            ...accepted.context,
            decline: createInputRuleDecline,
            next: ruleNext,
            tx,
          },
          accepted.match
        );

        if (
          outcome !== undefined &&
          !isInputRuleContinuation(outcome) &&
          !isInputRuleDecline(outcome)
        ) {
          throw invalidApplyResult();
        }
      });

      if (isInputRuleDecline(outcome)) return next();

      const continuation = outcome as
        | ReturnType<InsertTextInputRuleContext['next']>
        | undefined;
      const typesKey =
        continuation !== undefined &&
        (continuation.input?.text ?? input.text) === input.text;
      const prefixIsEmpty = prefix.changes.empty && !prefix.selection;
      let spec = prefix;
      const shouldArmRevert = !prefixIsEmpty || !typesKey;

      if (shouldArmRevert) {
        spec = state.transaction.extend(prefix, (tx) => {
          tx.tags.add(INPUT_RULE_TAG);
        });
      }

      const result = !continuation
        ? spec
        : continuation.input === undefined
          ? next.after(spec)
          : next.after(spec, {
              ...input,
              options:
                !continuation.input.options && prefixIsEmpty
                  ? input.options
                  : continuation.input.options,
              text: continuation.input.text,
            });

      if (
        !shouldArmRevert ||
        result === false ||
        hasPriorUpdateMutations(state, getUpdateStartValue(editor))
      ) {
        return result;
      }

      const typingView = getActiveCommandEditor();
      const viewRoot = typingView.read.view.root();
      const selectionBeforeRule = toModelSelection(
        state.selection.value(),
        viewRoot
      );
      const typingRoot = viewRoot ?? SelectionApi.root(selectionBeforeRule);
      const ruleToken = ruleState.dispatchToken;
      const ruleKey = input.text;
      let expectedAfter: EditorDocumentValue | undefined;

      const observedResult = state.transaction.extend(result, (tx) => {
        expectedAfter = tx.value();
      });

      if (!expectedAfter) return result;

      ruleState.pendingPostRule = {
        checked: false,
        expectedAfter,
        matched: false,
        token: ruleToken,
      };

      return attachTransactionSpecAfterCommit(observedResult, ({ commit }) => {
        const check = ruleState.pendingPostRule;

        ruleState.pendingPostRule = undefined;
        if (
          ruleState.lastCommit === commit &&
          ruleToken === ruleState.dispatchToken &&
          check?.token === ruleToken &&
          check.matched &&
          commit.tags.includes(INPUT_RULE_TAG) &&
          commit.changed.has('document', typingRoot) &&
          SelectionApi.equals(selectionBeforeRule, commit.selectionBefore)
        ) {
          ruleState.revertible = {
            afterChildren: typingView.read.children(),
            inverse: commit.inverseChanges,
            root: typingRoot,
            selection: commit.selectionBefore,
            selectionAfter: typingView.read.selection.value(),
            text: ruleKey,
            view: typingView,
          };
        }
      });
    }),
  ],
});
