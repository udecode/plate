import { test as base } from '@playwright/test';

import {
  readBrowserNativeEventTraceSeq,
  startBrowserNativeEventTrace,
  takeBrowserNativeEventTrace,
} from '../playwright/native-event-trace';
import type {
  BrowserNativeEventTraceEntry,
  EditorRoot,
} from '../playwright/types';
import type {
  DeviceGesture,
  DeviceKnownFailure,
  DeviceRunState,
} from './lane-types';
import {
  type DeviceWitnessStep,
  type DeviceWitnessViolation,
  judgeDeviceWitness,
} from './witness';

const TRACED_EVENTS = [
  'keydown',
  'pointerdown',
  'beforeinput',
  'input',
  'compositionstart',
  'compositionupdate',
  'compositionend',
] as const;

const sleep = (ms: number) =>
  new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });

export const createDeviceTraceSession = (
  platform: DeviceRunState['platform']
) => {
  const pages: Array<{
    events: BrowserNativeEventTraceEntry[];
    steps: DeviceWitnessStep[];
  }> = [];
  let steps: DeviceWitnessStep[] = [];
  let root: EditorRoot | null = null;

  const lastSeq = async () => (root ? readBrowserNativeEventTraceSeq(root) : 0);

  const trace = async (): Promise<BrowserNativeEventTraceEntry[]> => {
    if (!root) return [];

    const { entries } = await takeBrowserNativeEventTrace(root);

    return entries;
  };

  // Each gesture owns the sequence range from its first event until input
  // stays quiet, so a slow event cannot slip into the next step's window.
  const gesture: DeviceGesture = async (step, act) => {
    const seqStart = (await lastSeq()) + 1;
    const made = (await act()) ?? step;

    let last = seqStart - 1;
    if (root) {
      let quietSince = Date.now();
      const deadline = Date.now() + 4000;

      while (Date.now() < deadline) {
        await sleep(100);

        const seq = await lastSeq();

        if (seq !== last) {
          last = seq;
          quietSince = Date.now();
        } else if (Date.now() - quietSince >= 400) {
          break;
        }
      }
    }

    steps.push({ ...made, seqEnd: last + 1, seqStart });
  };

  // A new page restarts the trace's seq, so each page is judged on its own.
  const leavePage = async () => {
    if (root) pages.push({ events: await trace(), steps });
    steps = [];
    root = null;
  };

  const startTrace = async (target: EditorRoot) => {
    root = target;
    await startBrowserNativeEventTrace(target, {
      events: TRACED_EVENTS,
      maxEntries: 10_000,
    });
  };

  const witness = async (): Promise<{
    pages: Array<{
      events: BrowserNativeEventTraceEntry[];
      steps: DeviceWitnessStep[];
    }>;
    violations: DeviceWitnessViolation[];
  }> => {
    const all = [...pages, { events: await trace(), steps }];

    return {
      pages: all,
      violations: all.flatMap((judged) =>
        judgeDeviceWitness({ ...judged, platform })
      ),
    };
  };

  return {
    gesture,
    leavePage,
    startTrace,
    steps: (): readonly DeviceWitnessStep[] => steps,
    trace,
    witness,
  };
};

export const assertKnownDeviceFailure = async <T>({
  desired,
  issue,
  name,
  observed,
  read,
}: DeviceKnownFailure<T>): Promise<void> => {
  const same = (left: unknown, right: unknown) =>
    JSON.stringify(left) === JSON.stringify(right);
  // The keyboard can still be committing when the last tap settles, and
  // the known value can pass through on the way to the desired one, so
  // classify only a value that held for 500 ms.
  let value = await read();
  let stableSince = Date.now();
  let settled = false;

  for (const deadline = Date.now() + 3000; Date.now() < deadline;) {
    await sleep(100);

    const next = await read();

    if (!same(next, value)) {
      value = next;
      stableSince = Date.now();
      settled = false;
    } else if (Date.now() - stableSince >= 500) {
      settled = true;
      if (same(value, desired) || same(value, observed)) break;
    }
  }

  if (!settled) {
    throw new Error(
      `"${name}" never held one value for 500 ms; last read ${JSON.stringify(value)}.`
    );
  }
  if (same(value, desired)) {
    throw new Error(
      `The known failure "${name}" no longer reproduces; close ${issue} and assert the desired behavior.`
    );
  }
  if (!same(value, observed)) {
    throw new Error(
      `"${name}" read ${JSON.stringify(value)}, neither the desired ${JSON.stringify(desired)} nor the known failure ${JSON.stringify(observed)}.`
    );
  }
  const description = `${name} (${issue}): read ${JSON.stringify(value)}, desired ${JSON.stringify(desired)}`;

  // The list reporter prints test output but not annotations.
  process.stdout.write(`known product failure: ${description}\n`);
  base.info().annotations.push({
    description,
    type: 'known-product-failure',
  });
};
