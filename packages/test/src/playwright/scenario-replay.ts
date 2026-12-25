import {
  decodeScenarioStep,
  isJsonRecord,
  isNonnegativeInteger,
  isString,
  omitAbsentScenarioStepFields,
  readJsonArrayValues,
  readJsonObjectEntries,
} from './scenario-step-schema';
import type {
  BrowserScenarioReplay,
  BrowserScenarioReplayStep,
  BrowserScenarioStep,
  OffsetExpectation,
  SelectionSnapshotExpectation,
} from './types';

export {
  classifyScenarioTransportClaim,
  normalizeScenarioMetadata,
} from './scenario-metadata';
export {
  createScenarioReductionCandidates,
  summarizeScenarioReductionCandidate,
} from './scenario-reduction';

const REPLAY_STEP_KEYS = new Set([
  'iteration',
  'kind',
  'label',
  'replayable',
  'summary',
  'value',
  'warmLoop',
]);

const getScenarioStepLabel = (step: BrowserScenarioStep, index: number) =>
  step.label ?? `${index}:${step.kind}`;

const summarizeTextPayload = (text: string) => {
  const preview = text.length > 24 ? `${text.slice(0, 24)}...` : text;
  return `"${preview}" len=${text.length}`;
};

const summarizeSelectionOffset = (offset: OffsetExpectation) =>
  Array.isArray(offset) ? `${offset[0]}..${offset[1]}` : `${offset}`;

const summarizeSelectionPoint = (point: {
  offset: OffsetExpectation;
  path: readonly number[];
}) => `${point.path.join('.')}:${summarizeSelectionOffset(point.offset)}`;

const summarizeSelectionPayload = (selection: SelectionSnapshotExpectation) =>
  `${summarizeSelectionPoint(selection.anchor)} -> ${summarizeSelectionPoint(selection.focus)}`;

export const summarizeScenarioStep = (
  step: BrowserScenarioStep,
  index: number
) => {
  const label = getScenarioStepLabel(step, index);

  switch (step.kind) {
    case 'assertSelection':
    case 'select':
    case 'selectDOM': {
      return `${label}: ${step.kind} ${summarizeSelectionPayload(step.selection)}`;
    }
    case 'assertSelectionContract': {
      return `${label}: assertSelectionContract`;
    }
    case 'assertSelectedText':
    case 'assertText':
    case 'insertText':
    case 'pasteText':
    case 'type': {
      return `${label}: ${step.kind} ${summarizeTextPayload(step.text)}`;
    }
    case 'mutateTextDOM': {
      return `${label}: mutateTextDOM ${step.path.join('.')} ${summarizeTextPayload(step.text)}`;
    }
    case 'composeText': {
      return `${label}: composeText ${summarizeTextPayload(step.text)} via ${step.transport ?? 'default'}`;
    }
    case 'press': {
      return `${label}: press ${step.key}`;
    }
    case 'clickSelector': {
      return `${label}: clickSelector ${step.selector}`;
    }
    case 'clickTestId': {
      return `${label}: clickTestId ${step.testId}`;
    }
    case 'clickTextOffset':
    case 'doubleClickTextOffset': {
      return `${label}: ${step.kind} ${step.path.join('.')}:${step.offset}${
        step.kind === 'doubleClickTextOffset' && step.selectedText !== undefined
          ? ` selects ${summarizeTextPayload(step.selectedText)}`
          : ''
      }`;
    }
    case 'dragTextSelection': {
      return `${label}: dragTextSelection ${step.selector}`;
    }
    case 'assertWindowSelectionText': {
      if (step.text !== undefined) {
        return `${label}: assertWindowSelectionText ${summarizeTextPayload(step.text)}`;
      }
      if (step.contains !== undefined) {
        return `${label}: assertWindowSelectionText contains ${summarizeTextPayload(step.contains)}`;
      }
      return `${label}: assertWindowSelectionText ${step.notEmpty ? 'not empty' : 'current'}`;
    }
    default: {
      return `${label}: ${step.kind}`;
    }
  }
};

const mapReplayContainer = <T>(
  container: object,
  ancestors: Set<object>,
  build: (visit: (entry: unknown) => unknown) => T
): { replayable: boolean; value: unknown } => {
  if (ancestors.has(container)) {
    return { replayable: false, value: undefined };
  }

  ancestors.add(container);
  let replayable = true;
  const value = build((entry) => {
    const result = toReplayValue(entry, ancestors);
    replayable &&= result.replayable;
    return result.value;
  });
  ancestors.delete(container);

  return { replayable, value };
};

const toReplayValue = (
  value: unknown,
  ancestors = new Set<object>()
): { replayable: boolean; value: unknown } => {
  if (
    value === undefined ||
    typeof value === 'bigint' ||
    typeof value === 'function' ||
    typeof value === 'symbol' ||
    (typeof value === 'number' && !Number.isFinite(value))
  ) {
    return { replayable: false, value: undefined };
  }

  if (Array.isArray(value)) {
    const values = readJsonArrayValues(value);
    if (!values) return { replayable: false, value: undefined };

    return mapReplayContainer(value, ancestors, (visit) => values.map(visit));
  }

  if (value && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    const entries =
      prototype === Object.prototype || prototype === null
        ? readJsonObjectEntries(value as Record<string, unknown>)
        : null;
    if (!entries) return { replayable: false, value: undefined };

    return mapReplayContainer(value, ancestors, (visit) =>
      Object.fromEntries(
        entries.map(([key, entry]) => [key, visit(entry)] as const)
      )
    );
  }

  return { replayable: true, value };
};

const buildReplayStep = (
  step: BrowserScenarioStep,
  label: string,
  summary: string
): BrowserScenarioReplayStep => ({
  ...(step.iteration === undefined ? {} : { iteration: step.iteration }),
  kind: step.kind,
  label,
  replayable: true,
  summary,
  value: step,
  ...(step.warmLoop === undefined ? {} : { warmLoop: step.warmLoop }),
});

export const serializeScenarioStepForReplay = (
  step: BrowserScenarioStep,
  index: number
): BrowserScenarioReplayStep => {
  const { value, replayable } = toReplayValue(
    omitAbsentScenarioStepFields(step)
  );

  if (!replayable) {
    throw new TypeError(
      `Browser scenario step "${getScenarioStepLabel(step, index)}" is not serializable. Use editor.scenario.runImperative for arbitrary browser code.`
    );
  }

  const replayValue = decodeScenarioStep(value, `scenario.steps[${index}]`);

  return buildReplayStep(
    replayValue,
    getScenarioStepLabel(step, index),
    summarizeScenarioStep(step, index)
  );
};

const decodeScenarioReplayStep = (
  value: unknown,
  index: number
): BrowserScenarioReplayStep => {
  const path = `replay.steps[${index}]`;

  if (!isJsonRecord(value)) {
    throw new TypeError(`${path} must be a JSON object.`);
  }

  for (const key of Object.keys(value)) {
    if (!REPLAY_STEP_KEYS.has(key)) {
      throw new TypeError(`${path}.${key} is not valid replay metadata.`);
    }
  }
  if (
    value.replayable !== true ||
    !isString(value.kind) ||
    !isString(value.label) ||
    !isString(value.summary) ||
    (Object.hasOwn(value, 'iteration') &&
      !isNonnegativeInteger(value.iteration)) ||
    (Object.hasOwn(value, 'warmLoop') && !isString(value.warmLoop))
  ) {
    throw new TypeError(`${path} has invalid replay metadata.`);
  }

  const step = decodeScenarioStep(value.value, `${path}.value`);
  const expectedLabel = getScenarioStepLabel(step, index);
  const expectedSummary = summarizeScenarioStep(step, index);

  if (
    value.kind !== step.kind ||
    value.label !== expectedLabel ||
    value.summary !== expectedSummary ||
    value.iteration !== step.iteration ||
    value.warmLoop !== step.warmLoop
  ) {
    throw new TypeError(`${path} metadata does not match its scenario step.`);
  }

  return buildReplayStep(step, expectedLabel, expectedSummary);
};

export const decodeScenarioReplay = (value: unknown): BrowserScenarioReplay => {
  if (!isJsonRecord(value)) {
    throw new TypeError('Scenario replay must be a JSON object.');
  }
  if (
    value.replayable !== true ||
    !Array.isArray(value.steps) ||
    Object.keys(value).some((key) => key !== 'replayable' && key !== 'steps')
  ) {
    throw new TypeError('Scenario replay has an unsupported shape.');
  }

  return {
    replayable: true,
    steps: value.steps.map(decodeScenarioReplayStep),
  };
};

export const createScenarioReplay = (
  steps: readonly BrowserScenarioStep[]
): BrowserScenarioReplay => ({
  replayable: true,
  steps: steps.map(serializeScenarioStepForReplay),
});
