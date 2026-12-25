import { createScenarioReplay, summarizeScenarioStep } from './scenario-replay';
import type {
  BrowserScenarioReductionCandidate,
  BrowserScenarioReductionCandidateSummary,
  BrowserScenarioStep,
} from './types';

const getStepLabel = (step: BrowserScenarioStep, index: number) =>
  step.label ?? `${index}:${step.kind}`;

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

export const summarizeScenarioReductionCandidate = ({
  kind,
  label,
  removedSteps,
  removedRange,
  steps,
}: BrowserScenarioReductionCandidate): BrowserScenarioReductionCandidateSummary => ({
  kind,
  label,
  removedStepLabels: removedSteps.map(getStepLabel),
  removedStepSummaries: removedSteps.map(summarizeScenarioStep),
  removedRange,
  replay: createScenarioReplay(steps),
  stepLabels: steps.map(getStepLabel),
  stepSummaries: steps.map(summarizeScenarioStep),
});
