import {
  type Editor,
  type Element,
  type Range,
  RangeApi,
  definePlugin,
  txLocate,
  txSelection,
} from '../../../core';
import {
  type BlockDiagnosticInput,
  type Diagnostic,
  type DiagnosticAction,
  type DiagnosticAnalyzer,
  createDiagnosticsController,
} from '../../../diagnostics';

/** A replacement option on a finding, with an optional UI button label. */
export type LintFix = Readonly<{
  label?: string;
  text: string;
}>;

/** A live diagnostic produced for one text block, with no stored offsets. */
export type LintFinding = Readonly<{
  id: string;
  ruleId: string;
  severity: 'error' | 'info' | 'warning';
  message: string;
  /** The content text the rule matched. */
  text: string;
  fixes: readonly LintFix[];
}>;

/** A rule's match: UTF-16 offsets into the checked text, a message and fixes. */
export type LintMatch = Readonly<{
  start: number;
  end: number;
  message: string;
  fixes?: ReadonlyArray<string | LintFix>;
}>;

/** A sync or async content check that runs on one text block at a time. */
export type LintRule = Readonly<{
  id: string;
  severity: LintFinding['severity'];
  check: (
    text: string,
    context: Readonly<{ block: Element; editor: Editor; signal: AbortSignal }>
  ) => Iterable<LintMatch> | PromiseLike<Iterable<LintMatch>>;
}>;

/** Public reactive state for `BaseLintPlugin`. Findings stay private behind `api`. */
export type LintPluginState = Readonly<{
  rules: readonly LintRule[];
  /** False after `clear` until the next `run`. */
  active: boolean;
  /** Moves whenever the findings list changes. */
  version: number;
  /** The last checker failure. */
  error: Error | null;
}>;

const initialState: LintPluginState = {
  active: true,
  error: null,
  rules: [],
  version: 0,
};

const NO_FINDINGS: readonly LintFinding[] = Object.freeze([]);

const isPromiseLike = (
  value: ReturnType<LintRule['check']>
): value is PromiseLike<Iterable<LintMatch>> =>
  value !== null &&
  (typeof value === 'object' || typeof value === 'function') &&
  typeof (value as Partial<PromiseLike<unknown>>).then === 'function';

const normalizeFix = (fix: string | LintFix): LintFix =>
  typeof fix === 'string'
    ? { text: fix }
    : fix.label === undefined
      ? { text: fix.text }
      : { label: fix.label, text: fix.text };

const toBlockDiagnostics = (
  rule: LintRule,
  matches: Iterable<LintMatch>
): BlockDiagnosticInput[] =>
  Array.from(matches, (match): BlockDiagnosticInput => {
    const fixes = (match.fixes ?? []).map(normalizeFix);
    const actions: DiagnosticAction[] = fixes.map((fix, index) => ({
      edit: { kind: 'replace-text', text: fix.text },
      id: `lint-fix:${index}`,
      kind: 'quickfix',
      title: fix.label ?? fix.text,
    }));

    return {
      actions,
      code: rule.id,
      data: {
        fixes: fixes.map((fix): Readonly<Record<string, string>> =>
          fix.label === undefined
            ? { text: fix.text }
            : { label: fix.label, text: fix.text }
        ),
      },
      end: match.end,
      message: match.message,
      severity: rule.severity,
      start: match.start,
    };
  });

const rulesToAnalyzers = (
  plateEditor: Editor,
  rules: readonly LintRule[]
): readonly DiagnosticAnalyzer[] =>
  rules.map((rule, index) => ({
    check: ({ block, signal, text }) => {
      const result = rule.check(text, { block, editor: plateEditor, signal });

      if (isPromiseLike(result)) {
        return Promise.resolve(result).then((matches) =>
          toBlockDiagnostics(rule, matches)
        );
      }

      return toBlockDiagnostics(rule, result);
    },
    id: `${rule.id}#${index}`,
    owner: 'lint',
    scope: 'block',
  }));

const toLintFinding = (
  diag: Diagnostic,
  cache: WeakMap<Diagnostic, LintFinding>
): LintFinding => {
  let finding = cache.get(diag);

  if (!finding) {
    const rawFixes = (
      diag.data as Readonly<{ fixes?: readonly LintFix[] }> | undefined
    )?.fixes;
    const fixes: readonly LintFix[] = rawFixes
      ? rawFixes.map((fix) =>
          fix.label === undefined
            ? { text: fix.text }
            : { label: fix.label, text: fix.text }
        )
      : diag.actions
          .filter(
            (
              action
            ): action is DiagnosticAction & {
              edit: { kind: 'replace-text'; text: string };
            } => action.edit.kind === 'replace-text'
          )
          .map((action) => ({ label: action.title, text: action.edit.text }));

    finding = Object.freeze({
      fixes: Object.freeze(fixes),
      id: diag.id,
      message: diag.message,
      ruleId: diag.code ?? diag.owner,
      severity:
        diag.severity === 'error' || diag.severity === 'warning'
          ? diag.severity
          : 'info',
      text: diag.matchedText ?? '',
    });
    cache.set(diag, finding);
  }

  return finding;
};

/** Lint text blocks with app rules; findings follow edits and never go stale. */
export const BaseLintPlugin = definePlugin('lint', {
  initialState,
}).extend(({ editor, store }) => {
  const findingCache = new WeakMap<Diagnostic, LintFinding>();
  let currentRules: readonly LintRule[] = store.get('rules');
  let listCache: Readonly<{
    findings: readonly LintFinding[];
    source: readonly Diagnostic[];
  }> = {
    findings: NO_FINDINGS,
    source: [],
  };
  let atCache: Readonly<{
    findings: readonly LintFinding[];
    source: readonly Diagnostic[];
  }> = {
    findings: NO_FINDINGS,
    source: [],
  };

  const controller = createDiagnosticsController(editor, {
    analyzers: rulesToAnalyzers(editor, currentRules),
    attributes: (diag) => ({
      'data-lint-rule': diag.code ?? diag.owner,
      'data-lint-severity':
        diag.severity === 'error' || diag.severity === 'warning'
          ? diag.severity
          : 'info',
    }),
  });

  const syncFromController = () => {
    const ctrlState = controller.state();

    if (
      store.get('active') !== ctrlState.active ||
      store.get('version') !== ctrlState.version ||
      store.get('error') !== ctrlState.error
    ) {
      store.set({
        active: ctrlState.active,
        error: ctrlState.error,
        version: ctrlState.version,
      });
    }
  };

  const stopStateSync = controller.subscribeState(syncFromController);

  const ensureRulesSynced = () => {
    const nextRules = store.get('rules');

    if (nextRules !== currentRules) {
      currentRules = nextRules;
      controller.run(rulesToAnalyzers(editor, nextRules));
    }
  };

  const mapList = (
    source: readonly Diagnostic[],
    cache: Readonly<{
      findings: readonly LintFinding[];
      source: readonly Diagnostic[];
    }>
  ) => {
    if (cache.source === source) return cache;
    if (source.length === 0) {
      return { findings: NO_FINDINGS, source };
    }

    return {
      findings: Object.freeze(
        source.map((diag) => toLintFinding(diag, findingCache))
      ),
      source,
    };
  };

  return {
    activate: ({ acquire, beforePublish, onCleanup }) => {
      beforePublish(() => {
        ensureRulesSynced();
        controller.beforePublish();
      });
      acquire(() => {
        ensureRulesSynced();

        return controller.acquire();
      });
      onCleanup(() => {
        stopStateSync();
        controller.dispose();
      });
    },
    api: () => ({
      /**
       * Findings under the selection focus, ordered by severity descending
       * (`error`, `warning`, `info`), then offset and rule order. Returns a
       * reference-stable array for `useSyncExternalStore`.
       */
      at: (): readonly LintFinding[] => {
        ensureRulesSynced();
        if (!store.get('active')) return NO_FINDINGS;
        atCache = mapList(controller.at(), atCache);

        return atCache.findings;
      },
      /** Stop linting and drop every finding until the next `run`. */
      clear: () => {
        controller.clear();
        syncFromController();
      },
      /**
       * Dismiss a finding for this editor session without writing to the
       * document. Survives unrelated edits in the same block and resets on
       * `run`, `clear`, block removal, or editing the dismissed text.
       */
      dismiss: (id: string): boolean => {
        ensureRulesSynced();
        if (!store.get('active')) return false;

        return controller.dismiss(id);
      },
      /** Findings in document order, the same array until `version` moves. */
      findings: (): readonly LintFinding[] => {
        ensureRulesSynced();
        if (!store.get('active')) return NO_FINDINGS;
        listCache = mapList(controller.diagnostics(), listCache);

        return listCache.findings;
      },
      /** Resolve a live finding's current document range, or null if stale. */
      range: (id: string): Range | null => {
        ensureRulesSynced();
        if (!store.get('active')) return null;

        return controller.range(id);
      },
      /** Lint the whole document again; `rules` replaces the current rules. */
      run: (rules?: readonly LintRule[]) => {
        if (rules !== undefined) {
          currentRules = rules;
          store.set({ rules });
        } else {
          currentRules = store.get('rules');
        }
        controller.run(rulesToAnalyzers(editor, currentRules));
        syncFromController();
      },
    }),
    decorate: {
      observe: ({ refresh }) => controller.observeDecorations(refresh),
      read: ({ editor: view, entry }) => {
        ensureRulesSynced();
        if (!store.get('active')) return [];

        return controller.readDecorations(view, entry);
      },
      static: false,
    },
    on: {
      commit: ({ commit }) => {
        ensureRulesSynced();
        controller.handleCommit(commit);
      },
    },
    update: ({ editor: view, tx }) => ({
      /**
       * Replace a finding's text with one of its fixes as its own undo step.
       * Writes nothing and returns false when the finding is gone, has no fix
       * at `index`, or targets a locked or read-only range.
       */
      fix: txLocate(
        (args, place) => {
          controller.placedAction.current = null;
          if (!controller.rootMatches(view)) return args;

          const draft = controller.locateForTx(tx, args[0], true);

          if (!draft) return args;

          const placedKey = place.location(draft.key);

          if (placedKey === null) return args;

          const placedRange = place.location(draft.range);

          if (!RangeApi.isRange(placedRange)) return args;

          controller.placedAction.current = {
            framed: placedRange !== draft.range,
            id: args[0],
            key: draft.key,
            range: placedRange,
          };

          return args;
        },
        (id: string, index: number = 0): boolean => {
          if (!store.get('active')) return false;

          return (
            controller.applyActionInTx(view, tx, id, index).status === 'applied'
          );
        }
      ),
      /** Select the next or previous finding span from the selection, wrapping. */
      move: txSelection((delta: -1 | 1): boolean => {
        ensureRulesSynced();
        if (!store.get('active')) return false;

        return controller.moveInTx(view, tx, delta);
      }),
      /** Select a finding's text. */
      select: txSelection((id: string): boolean => {
        ensureRulesSynced();
        if (!store.get('active')) return false;

        return controller.selectInTx(view, tx, id);
      }),
    }),
  };
});
