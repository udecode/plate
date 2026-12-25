import type { BrowserNativeEventTraceEntry } from '../playwright/types';
import type {
  DeviceWitnessKey,
  DeviceWitnessPlatform,
  DeviceWitnessStep,
} from './witness';

export type WitnessEvent = Pick<
  BrowserNativeEventTraceEntry,
  | 'clientX'
  | 'clientY'
  | 'data'
  | 'inputType'
  | 'isComposing'
  | 'isTrusted'
  | 'key'
  | 'keyCode'
  | 'seq'
  | 'type'
>;

const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/;

export const expectedKey = (
  step: DeviceWitnessStep,
  platform: DeviceWitnessPlatform
): DeviceWitnessKey => {
  if (step.kind === 'key') return step.key;
  if (step.kind === 'strip') return platform === 'ios' ? null : 'Unidentified';
  return null;
};

export const isCompositionCommitKeydown = ({
  compositionData,
  compositionOpen,
  event,
  index,
  key,
  step,
  stepCompositionData,
  traced,
}: {
  compositionData: string | null;
  compositionOpen: boolean;
  event: WitnessEvent;
  index: number;
  key: DeviceWitnessKey;
  step: DeviceWitnessStep;
  stepCompositionData: string | null;
  traced: readonly WitnessEvent[];
}): boolean => {
  const [update, before, input, end] = traced.slice(index + 1, index + 5);

  return (
    key === 'Enter' &&
    compositionOpen &&
    stepCompositionData !== null &&
    compositionData === stepCompositionData &&
    event.isComposing === true &&
    update?.type === 'compositionupdate' &&
    update.isTrusted &&
    update.data === compositionData &&
    before?.type === 'beforeinput' &&
    before.isTrusted &&
    before.isComposing === true &&
    before.inputType === 'insertCompositionText' &&
    before.data === compositionData &&
    input?.type === 'input' &&
    input.isTrusted &&
    input.isComposing === true &&
    input.inputType === 'insertCompositionText' &&
    input.data === compositionData &&
    end?.type === 'compositionend' &&
    end.data === compositionData &&
    end.seq < step.seqEnd
  );
};

// On iOS Safari, a Korean jamo that joins or rewrites the preceding word
// (including multi-syllable bilingual rewrites like `한그` -> `한글`) emits
// one or more deleteContentBackward events followed by one Hangul insertText
// for a single keydown.
export const isIosKoreanJoinDelete = ({
  compositionOpen,
  event,
  index,
  platform,
  step,
  traced,
}: {
  compositionOpen: boolean;
  event: WitnessEvent;
  index: number;
  platform: DeviceWitnessPlatform;
  step: DeviceWitnessStep;
  traced: readonly WitnessEvent[];
}): boolean => {
  if (
    platform !== 'ios' ||
    step.kind !== 'key' ||
    compositionOpen ||
    event.inputType !== 'deleteContentBackward'
  ) {
    return false;
  }

  const remaining = traced
    .slice(index + 1)
    .filter(
      (candidate) =>
        candidate.seq < step.seqEnd && candidate.type === 'beforeinput'
    );
  const finalBeforeInput = remaining.at(-1);

  return (
    finalBeforeInput !== undefined &&
    remaining
      .slice(0, -1)
      .every(
        (candidate) =>
          candidate.isTrusted && candidate.inputType === 'deleteContentBackward'
      ) &&
    finalBeforeInput.isTrusted &&
    finalBeforeInput.inputType === 'insertText' &&
    typeof finalBeforeInput.data === 'string' &&
    HANGUL.test(finalBeforeInput.data)
  );
};

export const isAllowedUnpairedBeforeInput = ({
  compositionData,
  compositionOpen,
  event,
  index,
  keyedSteps,
  platform,
  step,
  stepCompositionData,
  stepCompositionInputData,
  traced,
}: {
  compositionData: string | null;
  compositionOpen: boolean;
  event: WitnessEvent;
  index: number;
  keyedSteps: ReadonlySet<DeviceWitnessStep>;
  platform: DeviceWitnessPlatform;
  step: DeviceWitnessStep;
  stepCompositionData: string | null;
  stepCompositionInputData: string | null;
  traced: readonly WitnessEvent[];
}): boolean => {
  if (
    step.kind === 'content' &&
    compositionOpen &&
    event.inputType === 'insertCompositionText'
  ) {
    return true;
  }
  if (platform !== 'ios') return false;

  // On iOS Safari, tapping a candidate-bar word or confirming an active
  // composition with Return commits the open composition with no keydown.
  if (
    compositionOpen &&
    (step.kind === 'strip' ||
      (step.kind === 'key' &&
        step.key === 'Enter' &&
        stepCompositionData !== null)) &&
    (event.inputType === 'insertCompositionText' ||
      event.inputType === 'deleteCompositionText' ||
      event.inputType === 'insertFromComposition')
  ) {
    return true;
  }

  // On iOS Safari, tapping a prediction in the typing-predictions bar replaces
  // the current word with insertReplacementText and no keydown, optionally
  // followed by an automatic trailing space insertText.
  if (step.kind === 'strip' && !compositionOpen) {
    const prevBeforeInput = traced
      .slice(0, index)
      .findLast((candidate) => candidate.type === 'beforeinput');

    if (
      event.inputType === 'insertReplacementText' ||
      (event.inputType === 'insertText' &&
        event.data === ' ' &&
        prevBeforeInput !== undefined &&
        prevBeforeInput.seq >= step.seqStart &&
        prevBeforeInput.inputType === 'insertReplacementText')
    ) {
      return true;
    }
  }

  // On iOS Safari, resuming Pinyin composition after replacing an expanded
  // selection can repeat the same composition draft twice in one step.
  return (
    step.kind === 'key' &&
    keyedSteps.has(step) &&
    compositionOpen &&
    event.isTrusted &&
    event.isComposing === true &&
    event.inputType === 'insertCompositionText' &&
    event.data !== null &&
    event.data === stepCompositionInputData &&
    event.data === compositionData
  );
};
