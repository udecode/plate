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
  BrowserNormalizedScenarioMetadata,
  BrowserScenarioMetadata,
  BrowserScenarioReductionCandidate,
  BrowserScenarioReductionCandidateSummary,
  BrowserScenarioReplay,
  BrowserScenarioReplayStep,
  BrowserScenarioStep,
  BrowserTransportClaim,
  OffsetExpectation,
  SelectionSnapshotExpectation,
} from './types';

/** Create candidate reduced scenarios from a failing scenario result. */
export const createScenarioReductionCandidates = (
  steps: readonly BrowserScenarioStep[]
): BrowserScenarioReductionCandidate[] => {
  const candidates: BrowserScenarioReductionCandidate[] = [];
  let warmRange: {
    end: number;
    iteration: number;
    start: number;
    warmLoop: string;
  } | null = null;

  const addWarmRangeCandidate = () => {
    if (!warmRange) return;
    if (warmRange.start === 0 && warmRange.end === steps.length) return;

    candidates.push({
      kind: 'iteration',
      label: `${warmRange.warmLoop}:iteration:${warmRange.iteration}`,
      removedRange: { end: warmRange.end, start: warmRange.start },
      removedSteps: steps.slice(warmRange.start, warmRange.end),
      steps: [
        ...steps.slice(0, warmRange.start),
        ...steps.slice(warmRange.end),
      ],
    });
  };

  for (const [index, step] of steps.entries()) {
    if (!step.warmLoop || step.iteration === undefined) {
      addWarmRangeCandidate();
      warmRange = null;
      continue;
    }

    if (
      warmRange &&
      warmRange.warmLoop === step.warmLoop &&
      warmRange.iteration === step.iteration
    ) {
      warmRange.end = index + 1;
      continue;
    }

    addWarmRangeCandidate();
    warmRange = {
      end: index + 1,
      iteration: step.iteration,
      start: index,
      warmLoop: step.warmLoop,
    };
  }

  addWarmRangeCandidate();

  for (let length = steps.length - 1; length > 0; length -= 1) {
    candidates.push({
      kind: 'prefix',
      label: `prefix:${length}`,
      removedRange: { end: steps.length, start: length },
      removedSteps: steps.slice(length),
      steps: steps.slice(0, length),
    });
  }

  for (let start = 1; start < steps.length; start += 1) {
    candidates.push({
      kind: 'suffix',
      label: `suffix:${start}`,
      removedRange: { end: start, start: 0 },
      removedSteps: steps.slice(0, start),
      steps: steps.slice(start),
    });
  }

  for (let index = 0; index < steps.length; index += 1) {
    candidates.push({
      kind: 'single-step',
      label: `without:${index}`,
      removedRange: { end: index + 1, start: index },
      removedSteps: steps.slice(index, index + 1),
      steps: [...steps.slice(0, index), ...steps.slice(index + 1)],
    });
  }

  return candidates.filter((candidate) => candidate.steps.length > 0);
};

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
  `${summarizeSelectionPoint(selection.anchor)} -> ${summarizeSelectionPoint(
    selection.focus
  )}`;

/** Summarize a scenario step for logs and reduction output. */
export const summarizeScenarioStep = (
  step: BrowserScenarioStep,
  index: number
) => {
  const label = getScenarioStepLabel(step, index);

  switch (step.kind) {
    case 'assertSelection':
    case 'select':
    case 'selectDOM': {
      return `${label}: ${step.kind} ${summarizeSelectionPayload(
        step.selection
      )}`;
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
      return `${label}: mutateTextDOM ${step.path.join(
        '.'
      )} ${summarizeTextPayload(step.text)}`;
    }
    case 'composeText': {
      return `${label}: composeText ${summarizeTextPayload(step.text)} via ${
        step.transport ?? 'default'
      }`;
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
        return `${label}: assertWindowSelectionText ${summarizeTextPayload(
          step.text
        )}`;
      }
      if (step.contains !== undefined) {
        return `${label}: assertWindowSelectionText contains ${summarizeTextPayload(
          step.contains
        )}`;
      }

      return `${label}: assertWindowSelectionText ${
        step.notEmpty ? 'not empty' : 'current'
      }`;
    }
    default: {
      return `${label}: ${step.kind}`;
    }
  }
};

const toReplayValue = (
  value: unknown,
  ancestors = new Set<object>()
): { replayable: boolean; value: unknown } => {
  if (
    value === undefined ||
    typeof value === 'bigint' ||
    typeof value === 'function' ||
    typeof value === 'symbol'
  ) {
    return { replayable: false, value: undefined };
  }

  if (typeof value === 'number' && !Number.isFinite(value)) {
    return { replayable: false, value: undefined };
  }

  if (Array.isArray(value)) {
    const values = readJsonArrayValues(value);

    if (!values || ancestors.has(value)) {
      return { replayable: false, value: undefined };
    }

    ancestors.add(value);
    let replayable = true;
    const arrayValue = values.map((entry) => {
      const result = toReplayValue(entry, ancestors);
      replayable &&= result.replayable;
      return result.value;
    });
    ancestors.delete(value);

    return { replayable, value: arrayValue };
  }

  if (value && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    const entries =
      prototype === Object.prototype || prototype === null
        ? readJsonObjectEntries(value as Record<string, unknown>)
        : null;

    if (!entries || ancestors.has(value)) {
      return { replayable: false, value: undefined };
    }

    ancestors.add(value);
    let replayable = true;
    const objectValue = Object.fromEntries(
      entries.map(([key, entry]) => {
        const result = toReplayValue(entry, ancestors);
        replayable &&= result.replayable;
        return [key, result.value] as const;
      })
    );
    ancestors.delete(value);

    return { replayable, value: objectValue };
  }

  return { replayable: true, value };
};

/** Serialize a scenario step into a replayable description. */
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

  return {
    ...(step.iteration === undefined ? {} : { iteration: step.iteration }),
    kind: step.kind,
    label: getScenarioStepLabel(step, index),
    replayable: true,
    summary: summarizeScenarioStep(step, index),
    value: replayValue,
    ...(step.warmLoop === undefined ? {} : { warmLoop: step.warmLoop }),
  };
};

const decodeScenarioReplayStep = (
  value: unknown,
  index: number
): BrowserScenarioReplayStep => {
  const path = `replay.steps[${index}]`;

  if (!isJsonRecord(value)) {
    throw new TypeError(`${path} must be a JSON object.`);
  }

  const allowedKeys = new Set([
    'iteration',
    'kind',
    'label',
    'replayable',
    'summary',
    'value',
    'warmLoop',
  ]);

  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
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

  return {
    ...(step.iteration === undefined ? {} : { iteration: step.iteration }),
    kind: step.kind,
    label: expectedLabel,
    replayable: true,
    summary: expectedSummary,
    value: step,
    ...(step.warmLoop === undefined ? {} : { warmLoop: step.warmLoop }),
  };
};

/** Decode and validate a canonical JSON scenario replay artifact. */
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

/** Create a replay artifact from scenario metadata and steps. */
export const createScenarioReplay = (
  steps: readonly BrowserScenarioStep[]
): BrowserScenarioReplay => {
  const replaySteps = steps.map(serializeScenarioStepForReplay);

  return {
    replayable: true,
    steps: replaySteps,
  };
};

/** Summarize a scenario reduction candidate for handoff output. */
export const summarizeScenarioReductionCandidate = ({
  kind,
  label,
  removedSteps,
  removedRange,
  steps,
}: BrowserScenarioReductionCandidate): BrowserScenarioReductionCandidateSummary => ({
  kind,
  label,
  removedStepLabels: removedSteps.map(getScenarioStepLabel),
  removedStepSummaries: removedSteps.map(summarizeScenarioStep),
  removedRange,
  replay: createScenarioReplay(steps),
  stepLabels: steps.map(getScenarioStepLabel),
  stepSummaries: steps.map(summarizeScenarioStep),
});

/** Normalize scenario metadata with defaults for transport and labels. */
export const normalizeScenarioMetadata = (
  metadata: BrowserScenarioMetadata = {}
): BrowserNormalizedScenarioMetadata => ({
  capabilities: Array.from(new Set(metadata.capabilities)).sort(),
  claim: classifyScenarioTransportClaim(metadata),
  platform: metadata.platform ?? null,
  transport: metadata.transport ?? null,
});

/** Classify the proof strength of a scenario transport claim. */
export const classifyScenarioTransportClaim = ({
  platform,
  transport,
}: BrowserScenarioMetadata): BrowserTransportClaim => {
  if (!transport) {
    return platform === 'mobile' ? 'playwright-mobile-viewport' : 'unspecified';
  }

  const normalized = transport.toLowerCase();

  if (normalized.includes('synthetic-datatransfer')) {
    return 'synthetic-datatransfer';
  }

  if (platform === 'mobile') {
    if (normalized.includes('composition')) {
      return 'mobile-synthetic-composition';
    }

    if (normalized.includes('semantic') || normalized.includes('handle')) {
      return 'mobile-semantic-handle';
    }

    if (normalized.includes('keyboard')) {
      return 'playwright-mobile-keyboard';
    }

    return 'playwright-mobile-viewport';
  }

  if (normalized.includes('native-composition')) {
    return 'desktop-native-ime-composition';
  }

  if (normalized.includes('synthetic-composition')) {
    return 'synthetic-composition';
  }

  if (normalized.includes('clipboard')) {
    return 'desktop-native-clipboard';
  }

  if (normalized.includes('semantic') || normalized.includes('handle')) {
    return normalized.includes('keyboard') || normalized.includes('click')
      ? 'mixed-native-and-semantic'
      : 'desktop-semantic-handle';
  }

  if (normalized.includes('native') || normalized.includes('keyboard')) {
    return 'desktop-native-keyboard';
  }

  return 'unspecified';
};
