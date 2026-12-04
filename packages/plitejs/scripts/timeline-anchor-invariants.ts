import assert from 'node:assert/strict';

import {
  createEditor,
  createEditorView,
  defineLens,
  definePlugin,
} from '../src';
import { destroyEditor, releaseEditor } from '../src/core/plugin-lifecycle';
import {
  bindTimelineRecordTrack,
  createTimeline,
  defineTimelineKeyframeRecordSet,
  evaluateEasing,
  evaluateTimelineTrack,
  frameToTimeMs,
  timeMsToFrame,
  type TimelineClockDriver,
  type TimelineEasing,
  type TimelineKeyframe,
  type TimelineSnapshot,
} from '../src/timeline';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const seedFlag = args.find((arg) => arg.startsWith('--seed='));
const caseFlag = args.find((arg) => arg.startsWith('--case='));
const selectedSeed = seedFlag ? Number(seedFlag.slice('--seed='.length)) : null;
const selectedCase = caseFlag ? caseFlag.slice('--case='.length) : null;

const createRng = (initialSeed: number) => {
  let state = initialSeed >>> 0 || 1;

  return {
    float: () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;

      return (state >>> 0) / 0x1_00_00_00_00;
    },
    int: (maxExclusive: number) => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;

      return (state >>> 0) % maxExclusive;
    },
  };
};

let casesRun = 0;

const runCase = (name: string, fn: () => void) => {
  if (selectedCase && !name.includes(selectedCase)) return;
  casesRun += 1;
  fn();
};

/** Independent naive linear-scan reference evaluator (zero shared production math). */
const referenceCubicY = (
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  targetX: number
): number => {
  if (targetX <= 0) return 0;
  if (targetX >= 1) return 1;

  let lo = 0;
  let hi = 1;

  for (let i = 0; i < 60; i += 1) {
    const mid = 0.5 * (lo + hi);
    const inv = 1 - mid;
    const x =
      3 * inv * inv * mid * x1 + 3 * inv * mid * mid * x2 + mid * mid * mid;

    if (x < targetX) lo = mid;
    else hi = mid;
  }

  const t = 0.5 * (lo + hi);
  const inv = 1 - t;

  return 3 * inv * inv * t * y1 + 3 * inv * t * t * y2 + t * t * t;
};

const referenceEvaluateTrack = (
  keyframes: readonly TimelineKeyframe[],
  initialValue: number,
  defaultEasing: TimelineEasing,
  timeMs: number
): number => {
  if (keyframes.length === 0) return initialValue;

  const sorted = [...keyframes]
    .map((kf, idx) => ({ idx, kf }))
    .sort((a, b) => {
      if (a.kf.atMs !== b.kf.atMs) return a.kf.atMs - b.kf.atMs;
      const aid = a.kf.id ?? '';
      const bid = b.kf.id ?? '';

      if (aid !== bid) return aid < bid ? -1 : 1;

      return a.idx - b.idx;
    })
    .map((entry) => entry.kf);

  const last = sorted.at(-1);

  if (timeMs < sorted[0].atMs) return sorted[0].value;
  if (last && timeMs >= last.atMs) {
    return last.value;
  }

  let leftIndex = 0;

  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i].atMs <= timeMs) leftIndex = i;
  }

  const prev = sorted[leftIndex];

  if (prev.atMs === timeMs || leftIndex === sorted.length - 1) {
    return prev.value;
  }

  const next = sorted[leftIndex + 1];
  const raw = (timeMs - prev.atMs) / (next.atMs - prev.atMs);
  const easing = prev.easing ?? defaultEasing;

  let eased: number;

  if (easing === 'hold') eased = raw >= 1 ? 1 : 0;
  else if (easing === 'linear') eased = raw;
  else if (easing === 'ease-in') eased = referenceCubicY(0.42, 0, 1, 1, raw);
  else if (easing === 'ease-out') eased = referenceCubicY(0, 0, 0.58, 1, raw);
  else if (easing === 'ease-in-out') {
    eased = referenceCubicY(0.42, 0, 0.58, 1, raw);
  } else if (Array.isArray(easing)) {
    eased = referenceCubicY(easing[0], easing[1], easing[2], easing[3], raw);
  } else {
    eased = easing(raw);
  }

  return prev.value + (next.value - prev.value) * eased;
};

const assertSeekParityLaw = (
  direct: TimelineSnapshot,
  scrubbed: TimelineSnapshot,
  directVal: number,
  scrubbedVal: number
) => {
  assert.equal(scrubbed.timeMs, direct.timeMs, '[seek-parity] timeMs mismatch');
  assert.equal(scrubbed.frame, direct.frame, '[seek-parity] frame mismatch');
  assert.equal(
    scrubbed.progress,
    direct.progress,
    '[seek-parity] progress mismatch'
  );
  assert.ok(
    Math.abs(scrubbedVal - directVal) <= 1e-9,
    `[seek-parity] track value drift: ${scrubbedVal} vs ${directVal}`
  );
};

const assertFrameRoundTripLaw = (frame: number, fps: number) => {
  const actual = timeMsToFrame(frameToTimeMs(frame, fps), fps);

  assert.equal(
    actual,
    frame,
    `[frame-round-trip] frame ${frame} at ${fps} fps round-tripped to ${actual}`
  );
};

const assertReentrancyOrderLaw = (deliveredFrames: readonly number[]) => {
  assert.deepEqual(
    deliveredFrames,
    [10, 10, 20, 20],
    `[reentrant-order] expected serialized [10, 10, 20, 20], got [${deliveredFrames.join(', ')}]`
  );
};

const assertZeroEditorPollutionLaw = (obs: {
  commits: number;
  versionAfter: number;
  versionBefore: number;
}) => {
  assert.equal(
    obs.commits,
    0,
    `[zero-pollution] expected 0 editor commits on timeline seeks, got ${obs.commits}`
  );
  assert.equal(
    obs.versionAfter,
    obs.versionBefore,
    `[zero-pollution] expected editor.version ${obs.versionBefore}, got ${obs.versionAfter}`
  );
};

// Calibration: prove every oracle law rejects a corrupted observation.
assertCalibration(
  'frame-round-trip-rejects-drift',
  '[frame-round-trip]',
  () => {
    const naiveFrame = Math.floor((frameToTimeMs(31, 60) * 60) / 1000);

    assert.equal(
      naiveFrame,
      31,
      '[frame-round-trip] uncalibrated naive floor must fail at frame 31 / 60fps'
    );
  }
);
assertCalibration('seek-parity-rejects-drift', '[seek-parity]', () => {
  const snap = createTimeline({ durationMs: 1000 }).seek(250);
  const drifted = { ...snap, timeMs: snap.timeMs + 0.01 };

  assertSeekParityLaw(snap, drifted, 0.25, 0.25);
});
assertCalibration(
  'reentrant-order-rejects-inversion',
  '[reentrant-order]',
  () => {
    assertReentrancyOrderLaw([10, 20, 20, 10]);
  }
);
assertCalibration('zero-pollution-rejects-commit', '[zero-pollution]', () => {
  assertZeroEditorPollutionLaw({
    commits: 1,
    versionAfter: 2,
    versionBefore: 1,
  });
});

const witnesses = {
  bezierOvershoot: false,
  bezierZeroSlope: false,
  boundTrackRefusedManualWrite: false,
  documentRecordBinding: false,
  frameRatesTested: 0,
  lensRecordConfinement: false,
  loopHalfOpenWrap: false,
  reentrantOrdered: false,
  releaseAndDestroyCleanup: false,
  sameTimestampTieBreak: false,
  sessionRecordBinding: false,
  zeroCommitSeeks: false,
};

runCase('frame-round-trip-all-rates', () => {
  const rates = [23.976, 24, 29.97, 30, 60, 120];
  const maxFrame = isLight ? 1800 : 12_000;

  for (const fps of rates) {
    for (let f = 0; f <= maxFrame; f += 1) {
      assertFrameRoundTripLaw(f, fps);
    }
    witnesses.frameRatesTested += 1;
  }
});

runCase('bezier-solvers-and-overshoot', () => {
  // Zero-slope edge cases where pure Newton-Raphson fails without bisection.
  const zeroSlope1 = evaluateEasing([0, 0, 0, 1], 0.5);
  const zeroSlope2 = evaluateEasing([1, 0, 0, 1], 0.5);
  const ref1 = referenceCubicY(0, 0, 0, 1, 0.5);
  const ref2 = referenceCubicY(1, 0, 0, 1, 0.5);

  assert.ok(Math.abs(zeroSlope1 - ref1) < 1e-5);
  assert.ok(Math.abs(zeroSlope2 - ref2) < 1e-5);
  witnesses.bezierZeroSlope = true;

  // Spring overshoot must not clamp output y to [0, 1].
  const overshoot = evaluateEasing([0.34, 1.56, 0.64, 1], 0.6);

  assert.ok(overshoot > 1, `expected overshoot > 1, got ${overshoot}`);
  assert.ok(
    Math.abs(overshoot - referenceCubicY(0.34, 1.56, 0.64, 1, 0.6)) < 1e-5
  );
  witnesses.bezierOvershoot = true;
});

runCase('seeded-track-differential-and-seek-parity', () => {
  const seeds =
    selectedSeed !== null
      ? [selectedSeed]
      : isLight
        ? [1, 2, 3, 4, 5]
        : Array.from({ length: 25 }, (_, i) => i + 1);
  const easings: readonly TimelineEasing[] = [
    'linear',
    'hold',
    'ease-in',
    'ease-out',
    'ease-in-out',
    [0.34, 1.56, 0.64, 1],
    [1, 0, 0, 1],
  ];

  for (const seed of seeds) {
    const rng = createRng(seed);
    const durationMs = 1000 + rng.int(60_000);
    const keyframeCount = 2 + rng.int(16);
    const keyframes: TimelineKeyframe[] = [];

    for (let i = 0; i < keyframeCount; i += 1) {
      // Intentionally generate duplicate timestamps to exercise tie-breaking.
      const atMs =
        i > 0 && rng.int(4) === 0
          ? keyframes[i - 1].atMs
          : rng.int(durationMs + 1);

      keyframes.push({
        atMs,
        easing: easings[rng.int(easings.length)],
        id: `kf-${rng.int(100)}`,
        value: Math.round((rng.float() * 200 - 100) * 1000) / 1000,
      });
    }

    const defaultEasing = easings[rng.int(easings.length)];
    const timeline = createTimeline({
      durationMs,
      fps: 60,
      tracks: {
        x: {
          defaultEasing,
          initialValue: 0,
          keyframes,
        },
      },
    });

    // Reverse keyframe input order for distinct ids and verify identical evaluation.
    const uniqueKeyframes = keyframes.map((kf, idx) => ({
      ...kf,
      id: `u-${String(idx).padStart(3, '0')}`,
    }));
    const reversedTimeline = createTimeline({
      durationMs,
      fps: 60,
      tracks: {
        x: {
          defaultEasing,
          initialValue: 0,
          keyframes: [...uniqueKeyframes].reverse(),
        },
      },
    });
    const forwardTimeline = createTimeline({
      durationMs,
      fps: 60,
      tracks: {
        x: {
          defaultEasing,
          initialValue: 0,
          keyframes: uniqueKeyframes,
        },
      },
    });

    const probes = isLight ? 24 : 64;

    for (let p = 0; p < probes; p += 1) {
      const targetFrame = rng.int(timeMsToFrame(durationMs, 60) + 1);
      const targetMs = Math.min(durationMs, frameToTimeMs(targetFrame, 60));

      const pureEval = timeline.evaluate('x', targetMs);
      const standaloneEval = evaluateTimelineTrack(
        { defaultEasing, initialValue: 0, keyframes },
        targetMs
      );
      const refEval = referenceEvaluateTrack(
        keyframes,
        0,
        defaultEasing,
        targetMs
      );

      assert.ok(Math.abs(pureEval - refEval) < 1e-5);
      assert.ok(Math.abs(standaloneEval - refEval) < 1e-5);

      // Forward vs backward scrub seek parity.
      const direct = timeline.seekFrame(targetFrame);
      const directVal = timeline.evaluate('x');

      timeline.seek(durationMs);
      timeline.seek(0);
      const scrubbed = timeline.seekFrame(targetFrame);
      const scrubbedVal = timeline.evaluate('x');

      assertSeekParityLaw(direct, scrubbed, directVal, scrubbedVal);

      // Total tie-break order independence across reversed input.
      assert.ok(
        Math.abs(
          forwardTimeline.evaluate('x', targetMs) -
            reversedTimeline.evaluate('x', targetMs)
        ) < 1e-9
      );
    }

    witnesses.sameTimestampTieBreak = true;
    timeline.destroy();
    forwardTimeline.destroy();
    reversedTimeline.destroy();
  }
});

runCase('loop-half-open-and-anchor-playback', () => {
  let scheduled: ((nowMs: number) => void) | null = null;
  let now = 0;
  const clock: TimelineClockDriver = {
    now: () => now,
    scheduleFrame: (cb) => {
      scheduled = cb;

      return () => {
        if (scheduled === cb) scheduled = null;
      };
    },
  };

  const timeline = createTimeline({
    clock,
    durationMs: 1000,
    fps: 60,
    loop: true,
    maxStepMs: 100,
  });

  // Closed seek allows hitting exact durationMs even when loop: true.
  assert.equal(timeline.seek(1000).timeMs, 1000);
  assert.equal(timeline.seekFrame(60).frame, 60);

  // step() and stepFrames() wrap half-open [0, durationMs).
  timeline.seek(0);
  for (let i = 0; i < 60; i += 1) {
    timeline.stepFrames(1);
  }
  assert.equal(timeline.getSnapshot().frame, 0);
  assert.equal(timeline.getSnapshot().timeMs, 0);
  witnesses.loopHalfOpenWrap = true;

  // Playback anchor math prevents cumulative 1/60 drift and clamps rAF spikes.
  timeline.setLoop(false);
  timeline.seek(0);
  timeline.play();
  assert.ok(scheduled !== null);
  scheduled(1000);
  // 60 frames of exact 1000/60 delta via anchor math.
  for (let i = 1; i <= 60; i += 1) {
    now = 1000 + (i * 1000) / 60;
    scheduled?.(now);
  }
  assert.equal(timeline.getSnapshot().timeMs, 1000);
  assert.equal(timeline.getSnapshot().frame, 60);
  assert.equal(timeline.getSnapshot().playing, false);
  timeline.destroy();
});

runCase('reentrant-seek-serialization', () => {
  const timeline = createTimeline({ durationMs: 1000, fps: 60 });
  const delivered: number[] = [];
  let triggered = false;

  timeline.subscribe((snap) => {
    delivered.push(snap.frame);
    if (!triggered && snap.frame === 10) {
      triggered = true;
      timeline.seekFrame(20);
    }
  });
  timeline.subscribe((snap) => {
    delivered.push(snap.frame);
    assert.equal(
      timeline.getSnapshot().frame,
      snap.frame,
      'getSnapshot() inside listener must match delivered snapshot'
    );
  });

  timeline.seekFrame(10);
  assertReentrancyOrderLaw(delivered);
  witnesses.reentrantOrdered = true;
  timeline.destroy();
});

runCase('record-bindings-view-confinement-and-zero-pollution', () => {
  const sessionKfSet = defineTimelineKeyframeRecordSet('tlSessionKf', {
    scope: 'session',
  });
  const docKfSet = defineTimelineKeyframeRecordSet('tlDocKf', {
    scope: 'document',
  });
  const plugin = definePlugin('timelineTestRecords', {
    schema: {
      records: {
        [docKfSet.name]: docKfSet.spec,
        [sessionKfSet.name]: sessionKfSet.spec,
      },
    },
  });

  const editor = createEditor({
    initialValue: [{ children: [{ text: 'hello' }], type: 'paragraph' }],
    plugins: [plugin],
  });

  const timeline = createTimeline({
    durationMs: 1000,
    editor,
    fps: 60,
    tracks: {
      docTrack: { initialValue: 0 },
      sessionTrack: { initialValue: 0 },
    },
  });

  const unbindSession = bindTimelineRecordTrack(
    timeline,
    editor,
    sessionKfSet,
    {
      trackId: 'sessionTrack',
    }
  );
  const unbindDoc = bindTimelineRecordTrack(timeline, editor, docKfSet, {
    trackId: 'docTrack',
  });

  assert.throws(() => {
    timeline.setTrackKeyframes('sessionTrack', [{ atMs: 0, value: 1 }]);
  }, /bound to a record set/);
  witnesses.boundTrackRefusedManualWrite = true;

  editor.update((tx) => {
    tx.records.put(sessionKfSet, 's0', {
      atMs: 0,
      trackId: 'sessionTrack',
      value: 10,
    });
    tx.records.put(sessionKfSet, 's1', {
      atMs: 1000,
      trackId: 'sessionTrack',
      value: 110,
    });
    tx.records.put(docKfSet, 'd0', { atMs: 0, trackId: 'docTrack', value: 0 });
    tx.records.put(docKfSet, 'd1', {
      atMs: 500,
      trackId: 'docTrack',
      value: 50,
    });
  });

  assert.equal(timeline.evaluate('sessionTrack', 500), 60);
  assert.equal(timeline.evaluate('docTrack', 250), 25);
  witnesses.sessionRecordBinding = true;
  witnesses.documentRecordBinding = true;

  // Verify 600 seeks cause 0 editor commits and 0 version bumps.
  let commitCount = 0;
  const stopSub = editor.subscribeCommit(() => {
    commitCount += 1;
  });
  const versionBefore = editor.version;

  for (let i = 0; i < 600; i += 1) {
    timeline.seekFrame(i % 61);
  }
  stopSub();
  assertZeroEditorPollutionLaw({
    commits: commitCount,
    versionAfter: editor.version,
    versionBefore,
  });
  witnesses.zeroCommitSeeks = true;

  // Verify EditorLens deny-by-default view sees 0 hidden records.
  const denyLens = defineLens({
    name: 'deny-timeline-records',
    records: {},
  });
  const lensView = createEditorView(editor, { lens: denyLens });
  const lensTimeline = createTimeline({
    durationMs: 1000,
    fps: 60,
    tracks: { sessionTrack: { initialValue: -1 } },
  });

  const unbindLens = bindTimelineRecordTrack(
    lensTimeline,
    lensView,
    sessionKfSet,
    {
      trackId: 'sessionTrack',
    }
  );

  assert.equal(lensTimeline.evaluate('sessionTrack', 500), -1);
  witnesses.lensRecordConfinement = true;
  unbindLens();
  lensTimeline.destroy();

  // Verify releaseEditor stops playback and cleans up bindings.
  timeline.play();
  assert.equal(timeline.getSnapshot().playing, true);
  releaseEditor(editor);
  assert.equal(timeline.getSnapshot().playing, false);
  unbindSession();
  unbindDoc();
  destroyEditor(editor);
  witnesses.releaseAndDestroyCleanup = true;
});

assertReached('frame-rates-verified', witnesses.frameRatesTested === 6);
assertReached('bezier-zero-slope-verified', witnesses.bezierZeroSlope);
assertReached('bezier-overshoot-verified', witnesses.bezierOvershoot);
assertReached(
  'same-timestamp-tiebreak-verified',
  witnesses.sameTimestampTieBreak
);
assertReached('loop-half-open-verified', witnesses.loopHalfOpenWrap);
assertReached('reentrant-ordered-verified', witnesses.reentrantOrdered);
assertReached(
  'session-record-binding-verified',
  witnesses.sessionRecordBinding
);
assertReached(
  'document-record-binding-verified',
  witnesses.documentRecordBinding
);
assertReached(
  'bound-track-refusal-verified',
  witnesses.boundTrackRefusedManualWrite
);
assertReached('zero-commit-seeks-verified', witnesses.zeroCommitSeeks);
assertReached(
  'lens-record-confinement-verified',
  witnesses.lensRecordConfinement
);
assertReached(
  'release-and-destroy-cleanup-verified',
  witnesses.releaseAndDestroyCleanup
);

console.log(
  `timeline-anchor-invariants passed (${casesRun} cases, mode=${isLight ? 'light' : 'full'})`
);
