import { isKernelTraceExpectation } from './scenario-step-kernel-validators';
import {
  type ValueValidator,
  hasOrderedNumberBounds,
  isBoolean,
  isCaretExpectation,
  isDOMSelectionExpectation,
  isDOMSelectionLocationExpectation,
  isJsonRecord,
  isNonemptyString,
  isNonemptyStringArray,
  isNonnegativeInteger,
  isNonnegativeNumber,
  isNumber,
  isOneOf,
  isPath,
  isPathOrNull,
  isRecord,
  isRenderBudget,
  isRenderedDOMShapeExpectation,
  isSelectionContractExpectation,
  isSelectionExpectation,
  isSelectionSnapshot,
  isString,
  isStringArray,
  isStringOrStringArray,
} from './scenario-step-validators';
import type { BrowserScenarioStep } from './types';

export {
  isJsonRecord,
  isNonnegativeInteger,
  isRecord,
  isString,
  readJsonArrayValues,
  readJsonObjectEntries,
} from './scenario-step-validators';

type ScenarioStepKind = BrowserScenarioStep['kind'];
type ScenarioStepShape = {
  optional?: Record<string, ValueValidator>;
  required?: Record<string, ValueValidator>;
  validate?: (value: Record<string, unknown>) => boolean;
};

const commonScenarioStepFields: Record<string, ValueValidator> = {
  iteration: isNonnegativeInteger,
  label: isString,
  warmLoop: isString,
};

const scenarioStepShapes = {
  activateShell: {
    required: {
      buttonName: isString,
      expectedSelection: isSelectionExpectation,
    },
  },
  applyChange: {
    optional: { tag: isStringOrStringArray },
    required: { change: isJsonRecord },
  },
  applyValueChange: {
    optional: { tag: isStringOrStringArray },
    required: { value: isJsonRecord },
  },
  assertBlockTexts: {
    optional: { startIndex: isNonnegativeInteger },
    required: { texts: isStringArray },
  },
  assertCapturedNodeKeyPath: {
    required: { name: isString, path: isPathOrNull },
  },
  assertDOMCaret: {
    required: { offset: isNonnegativeInteger, text: isString },
  },
  assertDOMSelection: {
    required: { selection: isDOMSelectionExpectation },
  },
  assertFocusOwner: {
    required: {
      focusOwner: isOneOf(
        'contenteditable',
        'editor',
        'internal-control',
        'none',
        'outside'
      ),
    },
  },
  assertKernelTrace: { required: { trace: isKernelTraceExpectation } },
  assertLastCommit: {},
  assertLastCommitIncludesTags: {
    required: { tags: isNonemptyStringArray },
  },
  assertLastCommitTags: { required: { tags: isStringArray } },
  assertLocatorCount: {
    optional: {
      count: isNonnegativeInteger,
      max: isNonnegativeInteger,
      min: isNonnegativeInteger,
    },
    required: { selector: isString },
    validate: (value) => {
      const hasCount = Object.hasOwn(value, 'count');
      const hasRange =
        Object.hasOwn(value, 'max') || Object.hasOwn(value, 'min');

      return hasCount ? !hasRange : hasRange && hasOrderedNumberBounds(value);
    },
  },
  assertLocatorCss: {
    optional: {
      index: isNonnegativeInteger,
      notValue: isString,
      value: isString,
    },
    required: { property: isString, selector: isString },
    validate: (value) =>
      Object.hasOwn(value, 'value') || Object.hasOwn(value, 'notValue'),
  },
  assertLocatorText: {
    optional: { contains: isNonemptyString, text: isString },
    required: { selector: isString },
    validate: (value) =>
      Object.hasOwn(value, 'contains') || Object.hasOwn(value, 'text'),
  },
  assertLocatorVerticalGap: {
    optional: { max: isNumber, min: isNumber },
    required: { afterSelector: isString, beforeSelector: isString },
    validate: (value) =>
      (Object.hasOwn(value, 'max') || Object.hasOwn(value, 'min')) &&
      hasOrderedNumberBounds(value),
  },
  assertLocatorVerticalOffset: {
    optional: { max: isNumber, min: isNumber },
    required: { innerSelector: isString, selector: isString },
    validate: (value) =>
      (Object.hasOwn(value, 'max') || Object.hasOwn(value, 'min')) &&
      hasOrderedNumberBounds(value),
  },
  assertModelSelectionExpanded: {},
  assertModelText: { required: { text: isNonemptyString } },
  assertRenderBudget: { required: { budget: isRenderBudget } },
  assertRenderedDOMShape: {
    required: { shape: isRenderedDOMShapeExpectation },
  },
  assertSelectedText: { required: { text: isString } },
  assertSelection: { required: { selection: isSelectionExpectation } },
  assertSelectionContract: {
    required: { expectation: isSelectionContractExpectation },
  },
  assertSelectionLocation: {
    required: { location: isDOMSelectionLocationExpectation },
  },
  assertText: { required: { text: isNonemptyString } },
  assertWindowSelectionText: {
    optional: {
      contains: isNonemptyString,
      notEmpty: isBoolean,
      text: isString,
    },
    validate: (value) =>
      value.notEmpty === true ||
      Object.hasOwn(value, 'contains') ||
      Object.hasOwn(value, 'text'),
  },
  captureNodeKey: { required: { name: isString, path: isPath } },
  clickSelector: { required: { selector: isString } },
  clickTestId: { required: { testId: isString } },
  clickTextOffset: {
    required: { offset: isNonnegativeInteger, path: isPath },
  },
  composeText: {
    optional: {
      committedText: isString,
      steps: isStringArray,
      transport: isOneOf('native', 'synthetic'),
    },
    required: { text: isString },
  },
  deleteBackward: {},
  deleteForward: {},
  doubleClickTextOffset: {
    optional: { selectedText: isString },
    required: { offset: isNonnegativeInteger, path: isPath },
  },
  dragTextSelection: {
    optional: {
      endXOffset: isNumber,
      index: isNonnegativeInteger,
      startXOffset: isNumber,
      steps: isNonnegativeInteger,
      yOffset: isNumber,
    },
    required: { selector: isString },
  },
  dropHtml: {
    optional: { text: isString },
    required: { html: isString },
  },
  fillControl: {
    required: { selector: isString, value: isString },
  },
  focus: {},
  insertText: { required: { text: isString } },
  mutateTextDOM: {
    optional: {
      data: isString,
      inputType: isString,
      selectionOffset: isNonnegativeInteger,
    },
    required: { path: isPath, text: isString },
  },
  pasteHtml: {
    optional: { text: isString },
    required: { html: isString },
  },
  pasteText: { required: { text: isString } },
  press: { required: { key: isString } },
  resetRenderProfiler: {},
  rootClick: {},
  rootMouseDown: {},
  select: { required: { selection: isSelectionSnapshot } },
  selectAll: {},
  selectDOM: { required: { selection: isSelectionSnapshot } },
  settle: { optional: { timeoutMs: isNonnegativeNumber } },
  snapshot: { required: { label: isString } },
  type: { required: { text: isString } },
  typeThenUndo: {
    required: {
      caretAfterType: isCaretExpectation,
      caretAfterUndo: isCaretExpectation,
      expectedModelTextAfterType: isString,
      expectedModelTextAfterUndo: isString,
      text: isString,
    },
  },
  undo: { optional: { expectedModelTextBefore: isString } },
} satisfies Record<ScenarioStepKind, ScenarioStepShape>;

export const decodeScenarioStep = (
  value: unknown,
  path: string
): BrowserScenarioStep => {
  if (!isJsonRecord(value)) {
    throw new TypeError(`${path} must be a JSON object.`);
  }
  if (!isString(value.kind) || !Object.hasOwn(scenarioStepShapes, value.kind)) {
    throw new TypeError(`${path}.kind is not a supported scenario step.`);
  }

  const kind = value.kind as ScenarioStepKind;
  const shape: ScenarioStepShape = scenarioStepShapes[kind];
  const required = shape.required ?? {};
  const optional = { ...commonScenarioStepFields, ...shape.optional };
  const allowedKeys = new Set([
    'kind',
    ...Object.keys(required),
    ...Object.keys(optional),
  ]);

  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new TypeError(`${path}.${key} is not valid for ${kind}.`);
    }
  }
  for (const [key, validate] of Object.entries(required)) {
    if (!Object.hasOwn(value, key) || !validate(value[key])) {
      throw new TypeError(`${path}.${key} is invalid for ${kind}.`);
    }
  }
  for (const [key, validate] of Object.entries(optional)) {
    if (Object.hasOwn(value, key) && !validate(value[key])) {
      throw new TypeError(`${path}.${key} is invalid for ${kind}.`);
    }
  }
  if (shape.validate && !shape.validate(value)) {
    throw new TypeError(`${path} does not contain a meaningful assertion.`);
  }

  return value as BrowserScenarioStep;
};

export const omitAbsentScenarioStepFields = (
  step: BrowserScenarioStep
): Record<string, unknown> => {
  if (
    !isRecord(step) ||
    !isString(step.kind) ||
    !Object.hasOwn(scenarioStepShapes, step.kind)
  ) {
    return step;
  }

  const shape: ScenarioStepShape = scenarioStepShapes[step.kind];
  const optional = { ...commonScenarioStepFields, ...shape.optional };
  const required = shape.required ?? {};

  return Object.fromEntries(
    Object.entries(step).filter(
      ([key, value]) =>
        value !== undefined ||
        !Object.hasOwn(optional, key) ||
        Object.hasOwn(required, key)
    )
  );
};
