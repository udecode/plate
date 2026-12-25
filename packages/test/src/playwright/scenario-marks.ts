import type {
  BrowserMarkClickTypingGauntletOptions,
  BrowserMarkTypingGauntletOptions,
  BrowserScenarioStep,
  BrowserToolbarMarkClickTypingGauntletOptions,
} from './types';

export const assertRepairCaretStep = (label: string): BrowserScenarioStep => ({
  kind: 'assertKernelTrace',
  label,
  trace: {
    eventFamily: 'repair',
    repairPolicy: { kind: 'repair-caret' },
    transition: { allowed: true },
  },
});

const createMarkClickTypingSteps = ({
  assertRepairTrace = false,
  clickPoint,
  domCaretAfterInsert,
  insertedText,
  labelPrefix,
  markSelection,
  selectionAfterInsert,
  selectionTransport = 'model',
  textAfterInsert,
  toggleStep,
}: Omit<BrowserMarkClickTypingGauntletOptions, 'hotkey'> & {
  assertRepairTrace?: boolean;
  labelPrefix: string;
  toggleStep: BrowserScenarioStep;
}): BrowserScenarioStep[] => [
  {
    kind: selectionTransport === 'dom' ? 'selectDOM' : 'select',
    label: 'select-mark-range',
    selection: markSelection,
  },
  toggleStep,
  {
    kind: 'clickTextOffset',
    label: `click-after-${labelPrefix}-split`,
    offset: clickPoint.offset,
    path: clickPoint.path,
  },
  {
    kind: 'type',
    label: `type-after-${labelPrefix}-click`,
    text: insertedText,
  },
  ...(assertRepairTrace
    ? [assertRepairCaretStep(`assert-repair-trace-after-${labelPrefix}-click`)]
    : []),
  {
    kind: 'assertText',
    label: `assert-text-after-${labelPrefix}-click`,
    text: textAfterInsert,
  },
  ...(selectionAfterInsert
    ? [
        {
          kind: 'assertSelection' as const,
          label: `assert-selection-after-${labelPrefix}-click`,
          selection: selectionAfterInsert,
        },
      ]
    : []),
  ...(domCaretAfterInsert
    ? [
        {
          kind: 'assertDOMCaret' as const,
          label: `assert-dom-caret-after-${labelPrefix}-click`,
          offset: domCaretAfterInsert.offset,
          text: domCaretAfterInsert.text,
        },
      ]
    : []),
];

export const createBrowserMarkTypingGauntlet = ({
  hotkey,
  insertedText,
  selection,
  textAfterInsert,
}: BrowserMarkTypingGauntletOptions): BrowserScenarioStep[] => [
  {
    kind: 'select',
    label: 'select-mark-start',
    selection,
  },
  {
    key: hotkey,
    kind: 'press',
    label: 'toggle-mark',
  },
  { kind: 'type', label: 'type-marked-text', text: insertedText },
  {
    kind: 'assertText',
    label: 'assert-marked-text',
    text: textAfterInsert,
  },
];

export const createBrowserMarkClickTypingGauntlet = ({
  hotkey,
  ...rest
}: BrowserMarkClickTypingGauntletOptions): BrowserScenarioStep[] =>
  createMarkClickTypingSteps({
    ...rest,
    labelPrefix: 'mark',
    toggleStep: {
      key: hotkey,
      kind: 'press',
      label: 'toggle-mark',
    },
  });

export const createBrowserToolbarMarkClickTypingGauntlet = ({
  markButtonTestId,
  ...rest
}: BrowserToolbarMarkClickTypingGauntletOptions): BrowserScenarioStep[] =>
  createMarkClickTypingSteps({
    ...rest,
    assertRepairTrace: true,
    labelPrefix: 'toolbar-mark',
    toggleStep: {
      kind: 'clickTestId',
      label: 'toggle-mark-from-toolbar',
      testId: markButtonTestId,
    },
  });
