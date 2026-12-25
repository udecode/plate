import { assertRepairCaretStep } from './scenario-marks';
import type {
  BrowserClipboardPasteGauntletOptions,
  BrowserCompositionGauntletOptions,
  BrowserDropDataGauntletOptions,
  BrowserFillStepOptions,
  BrowserInlineCutTypingGauntletOptions,
  BrowserInternalControlGauntletOptions,
  BrowserKernelTraceExpectation,
  BrowserNavigationTypingGauntletOptions,
  BrowserScenarioStep,
  BrowserShellActivationGauntletOptions,
  BrowserTextInsertionGauntletOptions,
} from './types';

export {
  createBrowserMarkClickTypingGauntlet,
  createBrowserMarkTypingGauntlet,
  createBrowserToolbarMarkClickTypingGauntlet,
} from './scenario-marks';

const assertAllowedTraceStep = (
  label: string,
  trace: Omit<BrowserKernelTraceExpectation, 'transition'>
): BrowserScenarioStep => ({
  kind: 'assertKernelTrace',
  label,
  trace: { ...trace, transition: { allowed: true } },
});

/** Frozen constructors for canonical serializable browser steps. */
export const browserStep = Object.freeze({
  fill: ({
    label,
    target,
    value,
  }: BrowserFillStepOptions): Extract<
    BrowserScenarioStep,
    { kind: 'fillControl' }
  > =>
    Object.freeze({
      kind: 'fillControl' as const,
      ...(label === undefined ? {} : { label }),
      selector: target,
      value,
    }),
});

export const createBrowserNavigationTypingGauntlet = ({
  insertedText,
  movedSelection,
  startSelection,
  textAfterInsert,
}: BrowserNavigationTypingGauntletOptions): BrowserScenarioStep[] => [
  { kind: 'select', label: 'select-start', selection: startSelection },
  { key: 'ArrowRight', kind: 'press', label: 'move-right' },
  {
    kind: 'assertSelection',
    label: 'assert-moved-selection',
    selection: movedSelection,
  },
  {
    kind: 'insertText',
    label: 'insert-after-navigation',
    text: insertedText,
  },
  { kind: 'assertText', label: 'assert-inserted-text', text: textAfterInsert },
];

export const createBrowserClipboardPasteGauntlet = ({
  html,
  plainText,
  textAfterPaste,
}: BrowserClipboardPasteGauntletOptions): BrowserScenarioStep[] => [
  { kind: 'selectAll', label: 'select-all' },
  { html, kind: 'pasteHtml', label: 'paste-html', text: plainText },
  assertAllowedTraceStep('assert-paste-command-trace', {
    commandKind: 'insert-data',
  }),
  assertRepairCaretStep('assert-paste-repair-trace'),
  { kind: 'assertText', label: 'assert-pasted-text', text: textAfterPaste },
];

export const createBrowserDropDataGauntlet = ({
  html,
  plainText,
  textAfterDrop,
}: BrowserDropDataGauntletOptions): BrowserScenarioStep[] => [
  { kind: 'dropHtml', label: 'drop-html', html, text: plainText },
  assertAllowedTraceStep('assert-drop-command-trace', {
    commandKind: 'insert-data',
    eventFamily: 'drop',
  }),
  { kind: 'assertText', label: 'assert-dropped-text', text: textAfterDrop },
];

export const createBrowserInlineCutTypingGauntlet = ({
  domShape,
  replacementText,
  selection,
  textAfterTyping,
}: BrowserInlineCutTypingGauntletOptions): BrowserScenarioStep[] => [
  { kind: 'select', label: 'select-inline-text', selection },
  { key: 'ControlOrMeta+X', kind: 'press', label: 'cut-inline-text' },
  assertAllowedTraceStep('assert-inline-cut-command-trace', {
    commandKind: 'delete-slice',
  }),
  ...(domShape?.afterCut
    ? [
        {
          kind: 'assertRenderedDOMShape' as const,
          label: 'assert-dom-shape-after-inline-cut',
          shape: domShape.afterCut,
        },
      ]
    : []),
  { kind: 'type', label: 'type-replacement', text: replacementText },
  assertRepairCaretStep('assert-inline-repair-trace-after-type'),
  {
    kind: 'assertText',
    label: 'assert-replacement-text',
    text: textAfterTyping,
  },
  ...(domShape?.afterTyping
    ? [
        {
          kind: 'assertRenderedDOMShape' as const,
          label: 'assert-dom-shape-after-inline-cut-typing',
          shape: domShape.afterTyping,
        },
      ]
    : []),
];

export const createBrowserInternalControlGauntlet = ({
  controlSelector,
  controlValue,
  followUpText,
  outerSelection,
  textAfterFollowUp,
}: BrowserInternalControlGauntletOptions): BrowserScenarioStep[] => [
  { kind: 'select', label: 'select-outer-editor', selection: outerSelection },
  {
    kind: 'fillControl',
    label: 'edit-internal-control',
    selector: controlSelector,
    value: controlValue,
  },
  {
    focusOwner: 'internal-control',
    kind: 'assertFocusOwner',
    label: 'assert-internal-control-focus',
  },
  {
    kind: 'assertSelection',
    label: 'assert-outer-selection-preserved',
    selection: outerSelection,
  },
  { kind: 'focus', label: 'focus-outer-editor' },
  {
    kind: 'insertText',
    label: 'insert-after-internal-control',
    text: followUpText,
  },
  assertAllowedTraceStep('assert-internal-control-follow-up-insert-trace', {
    commandKind: 'insert-text',
    eventFamily: 'repair',
    selectionChangeOrigin: 'browser-handle',
  }),
  {
    kind: 'assertText',
    label: 'assert-follow-up-text',
    text: textAfterFollowUp,
  },
];

export const createBrowserCompositionGauntlet = ({
  committedText,
  selection,
  steps,
  text,
  textAfterComposition,
  transport,
}: BrowserCompositionGauntletOptions): BrowserScenarioStep[] => [
  ...(selection
    ? [
        {
          kind: 'select' as const,
          label: 'select-composition-start',
          selection,
        },
      ]
    : []),
  {
    committedText,
    kind: 'composeText',
    label: 'compose-text',
    steps,
    text,
    transport,
  },
  assertAllowedTraceStep('assert-composition-start-trace', {
    eventFamily: 'compositionstart',
  }),
  assertAllowedTraceStep('assert-composition-update-trace', {
    eventFamily: 'compositionupdate',
  }),
  assertAllowedTraceStep('assert-composition-end-trace', {
    eventFamily: 'compositionend',
  }),
  {
    kind: 'assertText',
    label: 'assert-composed-text',
    text: textAfterComposition,
  },
];

export const createBrowserTextInsertionGauntlet = ({
  insertedText,
  textAfterInsert,
}: BrowserTextInsertionGauntletOptions): BrowserScenarioStep[] => [
  { kind: 'insertText', label: 'insert-text', text: insertedText },
  assertAllowedTraceStep('assert-text-insert-command-trace', {
    commandKind: 'insert-text',
    eventFamily: 'repair',
  }),
  { kind: 'assertText', label: 'assert-inserted-text', text: textAfterInsert },
];

export const createBrowserShellActivationGauntlet = ({
  buttonName,
  expectedSelection,
}: BrowserShellActivationGauntletOptions): BrowserScenarioStep[] => [
  {
    buttonName,
    expectedSelection,
    kind: 'activateShell',
    label: 'activate-shell',
  },
];
