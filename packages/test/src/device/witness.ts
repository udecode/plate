import {
  type WitnessEvent,
  expectedKey,
  isAllowedUnpairedBeforeInput,
  isCompositionCommitKeydown,
  isIosKoreanJoinDelete,
} from './witness-rules';

/** The `keydown` key a soft-keyboard tap produces, or null for none. */
export type DeviceWitnessKey = string | null;

export type DeviceWitnessPlatform = 'android' | 'ios';

/** One lane gesture, before the lane measures its trace range. */
export type DeviceWitnessGesture =
  | { kind: 'back'; label: string }
  | { kind: 'phone'; label: string }
  | {
      kind: 'content';
      label: string;
      /** Viewport point in CSS pixels that the touch aimed at. */
      target?: { x: number; y: number };
    }
  | {
      kind: 'key';
      label: string;
      /** The key this tap must produce. */
      key: DeviceWitnessKey;
    }
  | { kind: 'strip'; label: string };

/** One lane gesture and the trace sequence range its input may occupy. */
export type DeviceWitnessStep = DeviceWitnessGesture & {
  /** First trace `seq` that belongs to this step. */
  seqStart: number;
  /** First trace `seq` after the step settled. */
  seqEnd: number;
};

export type DeviceWitnessRule =
  | 'missing-key'
  | 'missing-pointer'
  | 'outside-window'
  | 'overlap'
  | 'pointer-miss'
  | 'unexpected-pointer'
  | 'unpaired-input'
  | 'untrusted'
  | 'wrong-key';

export type DeviceWitnessViolation = {
  detail: string;
  rule: DeviceWitnessRule;
  seq: number | null;
  step: string | null;
};

/**
 * Judge whether a trace could only have come from the lane's own touches.
 *
 * Every event that can deliver input must be trusted, and every event must
 * fall inside a step window. Every `keydown` must carry the key its step
 * produces, be an IME companion of a trusted Enter/13 in that same step, or
 * repeat and close the composition already active before that Enter step.
 * Every `beforeinput` needs its own preceding `keydown`, except a
 * composition commit carried by a content touch, an autocorrect replacement
 * that shares its key's `keydown`, and on iOS a commit or prediction-bar
 * replacement (`insertReplacementText`) by a candidate-bar tap or by Return,
 * a Korean syllable join that pairs `deleteContentBackward` with Hangul
 * `insertText` on one `keydown`, and a repeated composition draft in one
 * keyed step. Every `input` needs its own preceding `beforeinput` of
 * the same input type. A key or strip step that expects a key must show one,
 * except an iOS Return that commits the open composition. Content touches
 * must deliver a `pointerdown` near their target. An insertion that copies
 * all of this from inside a real tap window is indistinguishable here; the
 * guarded DevTools connection is what blocks it.
 */
export const judgeDeviceWitness = ({
  events,
  platform = 'android',
  steps,
  tolerancePx = 4,
}: {
  events: readonly WitnessEvent[];
  platform?: DeviceWitnessPlatform;
  steps: readonly DeviceWitnessStep[];
  tolerancePx?: number;
}): DeviceWitnessViolation[] => {
  const violations: DeviceWitnessViolation[] = [];
  const fail = (
    rule: DeviceWitnessRule,
    detail: string,
    at: { seq: number | null; step: string | null }
  ) => {
    violations.push({ ...at, detail, rule });
  };
  const ordered = steps.toSorted((a, b) => a.seqStart - b.seqStart);
  const traced = events
    .filter((event) => event.type !== 'selectionchange')
    .toSorted((a, b) => a.seq - b.seq);
  const enterSteps = new Set(
    ordered.filter(
      (step) =>
        expectedKey(step, platform) === 'Enter' &&
        traced.some(
          (event) =>
            event.seq >= step.seqStart &&
            event.seq < step.seqEnd &&
            event.type === 'keydown' &&
            event.isTrusted &&
            event.key === 'Enter' &&
            event.keyCode === 13
        )
    )
  );

  for (const [index, step] of ordered.entries()) {
    const next = ordered[index + 1];

    if (next && step.seqEnd > next.seqStart) {
      fail(
        'overlap',
        `${step.label} ends at ${step.seqEnd} after ${next.label} starts at ${next.seqStart}`,
        { seq: null, step: step.label }
      );
    }
  }

  let compositionOpen = false;
  let compositionData: string | null = null;
  let stepCompositionData: string | null = null;
  let stepCompositionInputData: string | null = null;
  let pendingKeydowns = 0;
  // A canceled beforeinput sends no input, so unmatched ones stay pending.
  let pendingBeforeInputs: Array<string | null> = [];
  let currentStep: DeviceWitnessStep | null = null;
  const backEscapes = new Set<DeviceWitnessStep>();
  const iosEnterCommitSteps = new Set<DeviceWitnessStep>();
  const pointerSteps = new Set<DeviceWitnessStep>();
  const keyedSteps = new Set<DeviceWitnessStep>();

  for (const [index, event] of traced.entries()) {
    const step =
      ordered.find(
        (candidate) =>
          event.seq >= candidate.seqStart && event.seq < candidate.seqEnd
      ) ?? null;
    const at = { seq: event.seq, step: step?.label ?? null };

    if (step !== currentStep) {
      stepCompositionData = compositionOpen ? compositionData : null;
      stepCompositionInputData = null;
      currentStep = step;
      pendingKeydowns = 0;
      pendingBeforeInputs = [];
    }
    // A selection write while composing makes the browser end the
    // composition from script; that compositionend repeats the last trusted
    // update and delivers no new text.
    const scriptEnd =
      event.type === 'compositionend' &&
      compositionOpen &&
      event.data === compositionData;

    if (!event.isTrusted && !scriptEnd) fail('untrusted', event.type, at);
    if (!step) {
      fail('outside-window', `${event.type} outside every lane gesture`, at);
      continue;
    }

    if (event.type === 'keydown') {
      if (step.kind === 'back') {
        if (
          event.isTrusted &&
          event.key === 'Escape' &&
          !backEscapes.has(step)
        ) {
          backEscapes.add(step);
        } else {
          fail(
            'wrong-key',
            `keydown key ${event.key}, expected at most one Escape`,
            at
          );
        }
        continue;
      }

      const key = expectedKey(step, platform);
      const compositionCommit = isCompositionCommitKeydown({
        compositionData,
        compositionOpen,
        event,
        index,
        key,
        step,
        stepCompositionData,
        traced,
      });
      // An IME-driven delete can arrive as Unidentified instead of Backspace.
      const matches =
        event.key === key ||
        (key === 'Backspace' && event.key === 'Unidentified') ||
        (event.isTrusted &&
          event.key === 'Unidentified' &&
          event.keyCode === 229 &&
          (enterSteps.has(step) || compositionCommit));

      if (!matches) {
        fail(
          'wrong-key',
          `keydown key ${event.key}, expected ${key ?? 'none'}`,
          at
        );
      }
      pendingKeydowns += 1;
      keyedSteps.add(step);
    } else if (event.type === 'beforeinput') {
      // The iPhone keyboard's autocorrect replaces the word before the key's
      // own text, so the replacement shares that key's keydown.
      const autocorrect =
        step.kind === 'key' && event.inputType === 'insertReplacementText';
      const koreanJoinDelete = isIosKoreanJoinDelete({
        compositionOpen,
        event,
        index,
        platform,
        step,
        traced,
      });

      pendingBeforeInputs.push(event.inputType ?? null);
      if (pendingKeydowns > 0) {
        if (
          event.inputType === 'insertCompositionText' &&
          event.isComposing === true
        ) {
          stepCompositionInputData = event.data;
        }
        if (!autocorrect && !koreanJoinDelete) pendingKeydowns -= 1;
      } else if (
        !isAllowedUnpairedBeforeInput({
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
        })
      ) {
        fail(
          'unpaired-input',
          `${event.inputType} without its own keydown`,
          at
        );
      }
    } else if (event.type === 'input') {
      const match = pendingBeforeInputs.indexOf(event.inputType ?? null);

      if (match === -1) {
        fail(
          'unpaired-input',
          `input ${event.inputType} without its own beforeinput`,
          at
        );
      } else {
        pendingBeforeInputs.splice(match, 1);
      }
    } else if (event.type === 'compositionstart') {
      compositionOpen = true;
    } else if (event.type === 'compositionupdate') {
      if (event.isTrusted) compositionData = event.data;
    } else if (event.type === 'compositionend') {
      if (
        platform === 'ios' &&
        step.kind === 'key' &&
        step.key === 'Enter' &&
        compositionOpen &&
        stepCompositionData !== null &&
        event.isTrusted &&
        event.data === stepCompositionData
      ) {
        iosEnterCommitSteps.add(step);
      }
      compositionOpen = false;
      compositionData = null;
    } else if (event.type === 'pointerdown') {
      if (step.kind !== 'content' || !step.target) {
        fail('unexpected-pointer', `pointerdown during ${step.kind} step`, at);
      } else {
        pointerSteps.add(step);

        const dx = Math.abs((event.clientX ?? Number.NaN) - step.target.x);
        const dy = Math.abs((event.clientY ?? Number.NaN) - step.target.y);

        if (!(dx <= tolerancePx && dy <= tolerancePx)) {
          fail(
            'pointer-miss',
            `pointerdown at ${event.clientX},${event.clientY}, target ${step.target.x},${step.target.y}`,
            at
          );
        }
      }
    }
  }

  for (const step of ordered) {
    if (
      expectedKey(step, platform) !== null &&
      !keyedSteps.has(step) &&
      !iosEnterCommitSteps.has(step)
    ) {
      fail('missing-key', `the ${step.label} tap produced no keydown`, {
        seq: null,
        step: step.label,
      });
    }
    if (step.kind === 'content' && !pointerSteps.has(step)) {
      fail('missing-pointer', 'the touch never reached the page', {
        seq: null,
        step: step.label,
      });
    }
  }

  return violations;
};
