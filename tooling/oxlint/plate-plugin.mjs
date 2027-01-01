import { privatePackageNamePattern } from '../scripts/finalize-plate-declarations.mjs';
import {
  lineIdentity,
  mergeBaselines,
  readBaseline,
} from '../scripts/finding-baseline.mjs';
import {
  clientPassiveEventListeners,
  jsHoistIntl,
  noDOMWindowTimer,
  noRawResizeObserver,
  noUnguardedKeyboardEventKey,
  noUnjustifiedPreventDefault,
  noUnscopedHas,
  noZeroMonotonicTimestamp,
  radixStateVariant,
} from './rules/browser-and-ui.mjs';
import {
  noBrandedValue,
  noListLandingCopy,
  noResolvedPointEquals,
  noSchemaPlacementCopy,
  noSelectionRootCopy,
  noStructuralMarkCopy,
} from './rules/plate-model.mjs';
import {
  effectListenerCleanupMismatch,
  effectObserverNeedsDisconnect,
  effectRafLoopNeedsCancel,
  noCloneOnValueChange,
  noForcedLayoutRead,
  noHooklessUseFunction,
  noHotPathFullScan,
  noInlineHydrationFlag,
  noStepInLoop,
  noUnreasonedStateSync,
  noUnscopedHeavySelector,
} from './rules/react-hooks.mjs';
import {
  editableOwnDOMTree,
  noBarePeerDelivery,
  noRawRootLookup,
} from './rules/runtime-isolation.mjs';
import {
  DISABLE_DIRECTIVE,
  lineOf,
  relativeFilename,
} from './rules/shared.mjs';
import {
  mockSpreadsModule,
  noExistenceOnlyTest,
  noFixedSleep,
  noOnlyOrUnconditionalSkip,
  noPollingLoopInTests,
  noRaisedTestTimeout,
  noSnapshot,
  noSourceTextTest,
  noWallClockBound,
} from './rules/testing.mjs';
import {
  exceptionFormat,
  noAnnotatedInferredCallback,
  noAsNever,
  noBuilderSatisfies,
  noEditorPick,
  noLowValueComments,
  noOneOffEditorType,
  noPackageKitExport,
  noParametersTypeof,
  noPliteJsdoc,
  noSecondName,
  noTsSuppression,
  requireSuppressionReason,
} from './rules/types-and-comments.mjs';

export const baselineFile = 'tooling/oxlint/plate-baseline.json';

// The findings in files udecode/plate-private tracks, so their lines stay private.
export const privateBaselineFile = 'tooling/oxlint/plate-baseline.private.json';

const baseline = mergeBaselines([
  readBaseline(baselineFile),
  readBaseline(privateBaselineFile),
]);

/** The environment `plate-baseline.mjs` lints with to count every instance. */
export const reportAllEnv = { PLATE_LINT_BASELINE: 'report-all' };

// Lines a `plate/<rule>` disable directive covers. oxlint suppresses those
// reports itself, so they never consume a baseline entry.
const exceptedLines = (context, ruleName) => {
  const { text } = context.sourceCode;
  const lines = new Set();
  for (const comment of context.sourceCode.getAllComments()) {
    const directive = DISABLE_DIRECTIVE.exec(comment.value);
    if (!directive?.[2].includes(`plate/${ruleName}`)) continue;
    const line = lineOf(text, comment.range[1]);
    lines.add(directive[1] === '-next-line' ? line + 1 : line);
  }
  return lines;
};

const wrapReportContext = (context, report) =>
  Object.create(context, {
    report: {
      configurable: true,
      enumerable: true,
      value: report,
      writable: true,
    },
  });

const EMPTY_VISITORS = Object.freeze({});
const PLATE_TIMER_RE = /\b(?:set|clear)(?:Timeout|Interval)\b/u;
const PLATE_DOT_KEY_RE = /\b(?:key|code)\b/u;
const PLATE_KEYBOARD_CONTEXT_RE =
  /KeyboardEvent|\bGridKey\b|key(?:down|up|press)|\b(?:altKey|ctrlKey|getModifierState|isComposing|keyCode|metaKey|repeat|shiftKey|which)\b/iu;
const PLATE_BRAND_RE = /plite|plate/iu;
const PLATE_PEER_DELIVERY_RE =
  /(?:deliver|postMessage|send|client|connection|peer|sink|socket)/iu;
const PLATE_ROOTS_RE = /root/iu;
const PLATE_INFERRED_CALLBACK_RE =
  /\.(?:read|transaction|update)\b|\b(?:useEditorSelector|useElementSelector|usePluginOption)\b/u;
const PLATE_TS_SUPPRESSION_RE = /@ts-(?:ignore|nocheck|expect-error)/iu;
const PLATE_EQUALS_RE = /equals/iu;
const PLATE_HOOK_NAME_RE = /\buse[A-Z]/u;
const PLATE_KIT_EXPORT_RE = /Kit|\\u(?:\{?(?:0*4[bB]|0*69|0*74)\}?)/u;
const PLATE_LAYOUT_READ_RE =
  /\b(?:getBoundingClientRect|offsetTop|offsetHeight|offsetWidth|getComputedStyle)\b/u;
const PLATE_STEP_CALL_RE =
  /(?:\.\s*step|(?:\?\.)?\s*\[\s*['"`]step['"`]\s*\])\s*(?:\?\.)?\s*\(/u;

const PLATE_TEXT_GUARDS = {
  'client-passive-event-listeners': (t) => t.includes('addEventListener'),
  'effect-listener-cleanup-mismatch': (t) => t.includes('addEventListener'),
  'effect-observer-needs-disconnect': (t) => t.includes('Observer'),
  'effect-raf-loop-needs-cancel': (t) => t.includes('requestAnimationFrame'),
  'exception-format': (t) =>
    t.includes('plate/') &&
    (t.includes('oxlint-disable') || t.includes('eslint-disable')),
  'js-hoist-intl': (t) => t.includes('Intl'),
  'mock-spreads-module': (t) => t.includes('mock'),
  'no-annotated-inferred-callback': (t) => PLATE_INFERRED_CALLBACK_RE.test(t),
  'no-as-never': (t) => t.includes('never'),
  'no-bare-peer-delivery': (t) => PLATE_PEER_DELIVERY_RE.test(t),
  'no-branded-value': (t) => PLATE_BRAND_RE.test(t),
  'no-builder-satisfies': (t) => t.includes('satisfies'),
  'no-clone-on-value-change': (t) =>
    t.includes('onValueChange') && t.includes('structuredClone'),
  'no-dom-window-timer': (t) => PLATE_TIMER_RE.test(t),
  'no-editor-pick': (t) => t.includes('Pick'),
  'no-existence-only-test': (t) =>
    t.includes('toBeDefined') || t.includes('toBeTruthy'),
  'no-fixed-sleep': (t) =>
    t.includes('waitForTimeout') || t.includes('setTimeout'),
  'no-forced-layout-read': (t) => PLATE_LAYOUT_READ_RE.test(t),
  'no-hookless-use-function': (t) => PLATE_HOOK_NAME_RE.test(t),
  'no-hot-path-full-scan': (t) =>
    t.includes('valueOf') ||
    t.includes('allBlocks') ||
    t.includes('blocksIn') ||
    t.includes('visitBlocks') ||
    t.includes('.toJSON') ||
    t.includes('.nodes'),
  'no-inline-hydration-flag': (t) => t.includes('useSyncExternalStore'),
  'no-list-landing-copy': (t) => t.includes('listType'),
  'no-low-value-comments': (t) => t.includes('//') || t.includes('/*'),
  'no-one-off-editor-type': (t) => t.includes('Editor'),
  'no-only-or-unconditional-skip': (t) =>
    t.includes('.only') || t.includes('.skip'),
  'no-package-kit-export': (t) => PLATE_KIT_EXPORT_RE.test(t),
  'no-parameters-typeof': (t) => t.includes('Parameters'),
  'no-plite-jsdoc': (t) =>
    t.includes('/**') && privatePackageNamePattern.test(t),
  'no-raised-test-timeout': (t) =>
    t.includes('timeout') ||
    t.includes('setDefaultTimeout') ||
    t.includes('setTimeout'),
  'no-raw-resize-observer': (t) => t.includes('ResizeObserver'),
  'no-raw-root-lookup': (t) => PLATE_ROOTS_RE.test(t),
  'no-resolved-point-equals': (t) => PLATE_EQUALS_RE.test(t),
  'no-schema-placement-copy': (t) =>
    t.includes('schema') || t.includes('getEditorSchema'),
  'no-second-name': (t) => t.includes('export') || t.includes('@deprecated'),
  'no-selection-root-copy': (t) => t.includes('root'),
  'no-snapshot': (t) => t.includes('Snapshot'),
  'no-source-text-test': (t) => t.includes('readFile'),
  'no-step-in-loop': (t) => PLATE_STEP_CALL_RE.test(t),
  'no-ts-suppression': (t) => PLATE_TS_SUPPRESSION_RE.test(t),
  'no-unguarded-keyboard-event-key': (t) =>
    PLATE_DOT_KEY_RE.test(t) && PLATE_KEYBOARD_CONTEXT_RE.test(t),
  'no-unjustified-prevent-default': (t) => t.includes('preventDefault'),
  'no-unreasoned-state-sync': (t) =>
    (t.includes('useEffect') || t.includes('useLayoutEffect')) &&
    (t.includes('useState') || t.includes('useReducer')),
  'no-unscoped-has': (t) => t.includes(':has(') || t.includes('has-['),
  'no-unscoped-heavy-selector': (t) => t.includes('useEditorSelector'),
  'no-wall-clock-bound': (t) =>
    t.includes('performance') || t.includes('Date.now') || t.includes('hrtime'),
  'no-zero-monotonic-timestamp': (t) => t.includes('performance.now'),
  'radix-state-variant': (t) => t.includes('radix-ui'),
  'require-suppression-reason': (t) =>
    t.includes('oxlint-disable') ||
    t.includes('eslint-disable') ||
    t.includes('@ts-'),
};

const withTextGuard = (ruleName, rule) => {
  const guard = PLATE_TEXT_GUARDS[ruleName];
  if (!guard || typeof rule?.create !== 'function') return rule;
  return {
    ...rule,
    create(context) {
      const text = context.sourceCode?.text;
      if (typeof text === 'string' && !guard(text)) return EMPTY_VISITORS;
      return rule.create(context);
    },
  };
};

export const withBaseline = (ruleName, rule, entries = baseline) => {
  const ruleEntries = entries[`plate/${ruleName}`];
  return withTextGuard(ruleName, {
    ...rule,
    baselined: true,
    create(context) {
      const listed = ruleEntries?.[relativeFilename(context)] ?? [];
      const counted = (descriptor) => ({
        ...descriptor,
        data: { ...descriptor.data, baselined: String(listed.length) },
      });
      const reportAll =
        process.env.PLATE_LINT_BASELINE === reportAllEnv.PLATE_LINT_BASELINE;
      if (reportAll || listed.length === 0) {
        return rule.create(
          wrapReportContext(context, (descriptor) =>
            context.report(counted(descriptor))
          )
        );
      }
      const found = [];
      const visitors = rule.create(
        wrapReportContext(context, (descriptor) => found.push(descriptor))
      );
      const exit = visitors['Program:exit'];

      return {
        ...visitors,
        'Program:exit'(node) {
          exit?.(node);
          if (found.length === 0) return;
          const { text } = context.sourceCode;
          const excepted = exceptedLines(context, ruleName);
          const unlisted = [...listed];
          for (const descriptor of found) {
            const line = lineOf(text, descriptor.node.range[0]);
            const index = excepted.has(line)
              ? -1
              : unlisted.indexOf(lineIdentity(text, line));
            if (index !== -1) {
              unlisted.splice(index, 1);
              continue;
            }
            context.report(counted(descriptor));
          }
        },
      };
    },
  });
};

export { noAsNever };

export default {
  meta: {
    name: 'plate',
  },
  rules: {
    'client-passive-event-listeners': withBaseline(
      'client-passive-event-listeners',
      clientPassiveEventListeners
    ),
    'editable-own-dom-tree': withBaseline(
      'editable-own-dom-tree',
      editableOwnDOMTree
    ),
    'effect-listener-cleanup-mismatch': withBaseline(
      'effect-listener-cleanup-mismatch',
      effectListenerCleanupMismatch
    ),
    'effect-observer-needs-disconnect': withBaseline(
      'effect-observer-needs-disconnect',
      effectObserverNeedsDisconnect
    ),
    'effect-raf-loop-needs-cancel': withBaseline(
      'effect-raf-loop-needs-cancel',
      effectRafLoopNeedsCancel
    ),
    'exception-format': withTextGuard('exception-format', exceptionFormat),
    'js-hoist-intl': withBaseline('js-hoist-intl', jsHoistIntl),
    'mock-spreads-module': withBaseline(
      'mock-spreads-module',
      mockSpreadsModule
    ),
    'no-annotated-inferred-callback': withTextGuard(
      'no-annotated-inferred-callback',
      noAnnotatedInferredCallback
    ),
    'no-as-never': withBaseline('no-as-never', noAsNever),
    'no-bare-peer-delivery': withBaseline(
      'no-bare-peer-delivery',
      noBarePeerDelivery
    ),
    'no-branded-value': withBaseline('no-branded-value', noBrandedValue),
    'no-builder-satisfies': withBaseline(
      'no-builder-satisfies',
      noBuilderSatisfies
    ),
    'no-clone-on-value-change': withTextGuard(
      'no-clone-on-value-change',
      noCloneOnValueChange
    ),
    'no-dom-window-timer': withTextGuard(
      'no-dom-window-timer',
      noDOMWindowTimer
    ),
    'no-editor-pick': withBaseline('no-editor-pick', noEditorPick),
    'no-existence-only-test': withBaseline(
      'no-existence-only-test',
      noExistenceOnlyTest
    ),
    'no-fixed-sleep': withBaseline('no-fixed-sleep', noFixedSleep),
    'no-forced-layout-read': withBaseline(
      'no-forced-layout-read',
      noForcedLayoutRead
    ),
    'no-hookless-use-function': withBaseline(
      'no-hookless-use-function',
      noHooklessUseFunction
    ),
    'no-hot-path-full-scan': withBaseline(
      'no-hot-path-full-scan',
      noHotPathFullScan
    ),
    'no-inline-hydration-flag': withTextGuard(
      'no-inline-hydration-flag',
      noInlineHydrationFlag
    ),
    'no-list-landing-copy': withBaseline(
      'no-list-landing-copy',
      noListLandingCopy
    ),
    'no-low-value-comments': withBaseline(
      'no-low-value-comments',
      noLowValueComments
    ),
    'no-one-off-editor-type': withBaseline(
      'no-one-off-editor-type',
      noOneOffEditorType
    ),
    'no-only-or-unconditional-skip': withBaseline(
      'no-only-or-unconditional-skip',
      noOnlyOrUnconditionalSkip
    ),
    'no-package-kit-export': withTextGuard(
      'no-package-kit-export',
      noPackageKitExport
    ),
    'no-parameters-typeof': withBaseline(
      'no-parameters-typeof',
      noParametersTypeof
    ),
    'no-plite-jsdoc': withBaseline('no-plite-jsdoc', noPliteJsdoc),
    'no-polling-loop-in-tests': withBaseline(
      'no-polling-loop-in-tests',
      noPollingLoopInTests
    ),
    'no-raised-test-timeout': withBaseline(
      'no-raised-test-timeout',
      noRaisedTestTimeout
    ),
    'no-raw-resize-observer': withBaseline(
      'no-raw-resize-observer',
      noRawResizeObserver
    ),
    'no-raw-root-lookup': withTextGuard('no-raw-root-lookup', noRawRootLookup),
    'no-resolved-point-equals': withBaseline(
      'no-resolved-point-equals',
      noResolvedPointEquals
    ),
    'no-schema-placement-copy': withBaseline(
      'no-schema-placement-copy',
      noSchemaPlacementCopy
    ),
    'no-second-name': withBaseline('no-second-name', noSecondName),
    'no-selection-root-copy': withBaseline(
      'no-selection-root-copy',
      noSelectionRootCopy
    ),
    'no-snapshot': withBaseline('no-snapshot', noSnapshot),
    'no-source-text-test': withBaseline(
      'no-source-text-test',
      noSourceTextTest
    ),
    'no-step-in-loop': withBaseline('no-step-in-loop', noStepInLoop),
    'no-structural-mark-copy': withBaseline(
      'no-structural-mark-copy',
      noStructuralMarkCopy
    ),
    'no-ts-suppression': withBaseline('no-ts-suppression', noTsSuppression),
    'no-unguarded-keyboard-event-key': withTextGuard(
      'no-unguarded-keyboard-event-key',
      noUnguardedKeyboardEventKey
    ),
    'no-unjustified-prevent-default': withBaseline(
      'no-unjustified-prevent-default',
      noUnjustifiedPreventDefault
    ),
    'no-unreasoned-state-sync': withBaseline(
      'no-unreasoned-state-sync',
      noUnreasonedStateSync
    ),
    'no-unscoped-has': withBaseline('no-unscoped-has', noUnscopedHas),
    'no-unscoped-heavy-selector': withBaseline(
      'no-unscoped-heavy-selector',
      noUnscopedHeavySelector
    ),
    'no-wall-clock-bound': withBaseline(
      'no-wall-clock-bound',
      noWallClockBound
    ),
    'no-zero-monotonic-timestamp': withTextGuard(
      'no-zero-monotonic-timestamp',
      noZeroMonotonicTimestamp
    ),
    'radix-state-variant': withTextGuard(
      'radix-state-variant',
      radixStateVariant
    ),
    'require-suppression-reason': withBaseline(
      'require-suppression-reason',
      requireSuppressionReason
    ),
  },
};
