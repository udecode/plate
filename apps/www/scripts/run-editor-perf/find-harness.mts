import puppeteer, {
  type CDPSession,
  type KeyInput,
  type Page,
} from 'puppeteer';

import {
  type FindBurst,
  type FindReadBack,
  type FindSample,
  findStep,
  findStepKey,
} from '../../src/app/dev/editor-perf/find-workload';
import {
  assertFindState,
  describeKeyMisses,
  expectAfterFindStep,
  FIND_CALL_TIMEOUT_MS,
  FIND_DRAIN_MS,
  FIND_FIRST_FRAME_ACTIONS,
  FIND_SCAN_FUNCTIONS,
  type FindCohort,
  type FindDoc,
  type FindRunOptions,
} from './find-constants.mts';
import { hasFlag, waitForHarness } from './shared.mts';

export async function callFindHarness<T>(
  page: Page,
  method:
    | 'arm'
    | 'between'
    | 'burst'
    | 'finish'
    | 'mount'
    | 'prepare'
    | 'readBack'
    | 'unmount',
  argument?: unknown
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `Find harness stalled: ${method} ran past ${FIND_CALL_TIMEOUT_MS}ms`
        )
      );
    }, FIND_CALL_TIMEOUT_MS);
  });
  const call = page.evaluate(
    (innerMethod, innerArgument) => {
      const find = (
        window as typeof window & {
          __editorPerfHarness?: {
            find: Record<string, (argument?: unknown) => unknown>;
          };
        }
      ).__editorPerfHarness?.find;

      if (!find) throw new Error('Editor perf harness not available on window');

      return find[innerMethod](innerArgument);
    },
    method,
    argument
  ) as Promise<T>;

  try {
    return await Promise.race([call, stalled]);
  } finally {
    clearTimeout(timer);
  }
}

export async function takeFindScan(client: CDPSession, scripts: Set<string>) {
  const { result } = await client.send('Profiler.takePreciseCoverage');
  const calls: Record<string, number> = {};

  for (const script of result) {
    for (const fn of script.functions) {
      if (
        !(FIND_SCAN_FUNCTIONS as readonly string[]).includes(fn.functionName)
      ) {
        continue;
      }
      scripts.add(script.url);
      calls[fn.functionName] =
        (calls[fn.functionName] ?? 0) + (fn.ranges[0]?.count ?? 0);
    }
  }

  return {
    textRunsScanned: calls.getTextEntryRanges ?? 0,
    searches: calls.findTextRanges ?? 0,
  };
}

export async function openFindPage({
  coverage,
  timeoutMs,
  url,
}: {
  coverage: boolean;
  timeoutMs: number;
  url: string;
}) {
  const browser = await puppeteer.launch({
    headless: !hasFlag('headed'),
    protocolTimeout: FIND_CALL_TIMEOUT_MS + 30_000,
  });
  const page = await browser.newPage();
  const client = await page.createCDPSession();

  // Puppeteer enables the Performance domain, which turns every
  // console.timeStamp into a metrics event. React's dev build stamps each
  // component render, so a 10k-block mount floods the protocol until the page
  // stops answering, and every timed render pays for the event. Production
  // React stamps nothing.
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(console, 'timeStamp', { value: undefined });
  });

  if (coverage) {
    // Coverage started after the scripts compile loses calls once V8
    // optimizes the scan, so it starts before the page loads.
    await client.send('Profiler.enable');
    await client.send('Profiler.startPreciseCoverage', {
      callCount: true,
      detailed: true,
    });
  }
  page.setDefaultTimeout(timeoutMs);
  await page.goto(url, { waitUntil: 'networkidle2' });
  await waitForHarness(page, timeoutMs);

  return { browser, client, page };
}

export async function closeFindBrowser(
  browser: Awaited<ReturnType<typeof puppeteer.launch>>
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const closed = await Promise.race([
    browser.close().then(
      () => true,
      () => false
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), 15_000);
    }),
  ]);

  clearTimeout(timer);
  if (!closed) browser.process()?.kill('SIGKILL');
}

export async function runFindBurst<T>({
  cohort,
  doc,
  firstIndex,
  inspect,
  measure,
  options,
  page,
  steps,
}: {
  cohort: FindCohort;
  doc: FindDoc;
  firstIndex: number;
  inspect: boolean;
  measure: (burst: () => Promise<FindSample>) => Promise<[FindSample, T]>;
  options: FindRunOptions;
  page: Page;
  steps: number;
}) {
  const { action } = cohort;
  const burst: FindBurst = {
    action,
    drainMs: FIND_DRAIN_MS,
    firstIndex,
    inspect,
    plantMs: options.plantMs,
    refresh: options.refresh,
    steps,
  };
  let run: () => Promise<FindSample>;

  if (cohort.input === 'trusted') {
    await callFindHarness(page, 'prepare', { action, index: firstIndex });
    run = async () => {
      await callFindHarness(page, 'arm', {
        inspect,
        plantMs: burst.plantMs,
        refresh: burst.refresh,
      });
      for (let offset = 0; offset < steps; offset++) {
        const key = findStepKey(findStep(action, firstIndex + offset));

        if (!key) throw new Error(`Find ${cohort.id} step has no key`);
        await page.keyboard.press(key as KeyInput);
        await callFindHarness(page, 'between');
      }

      return callFindHarness<FindSample>(page, 'finish', burst);
    };
  } else {
    run = () => callFindHarness<FindSample>(page, 'burst', burst);
  }

  const [sample, measured] = await measure(run);
  const lastIndex = firstIndex + steps - 1;
  const label = `${cohort.id} steps ${firstIndex}-${lastIndex}`;
  const problems: string[] = [];

  if (sample.firstIndex !== firstIndex) {
    problems.push(`first index ${sample.firstIndex}`);
  }
  if (sample.changedSteps !== steps) {
    problems.push(`${steps - sample.changedSteps} steps changed nothing`);
  }
  if (cohort.input === 'trusted' && !sample.trustedInput) {
    problems.push(
      `${sample.inputEvents} keydown and beforeinput events, not all trusted`
    );
  }
  if (cohort.input === 'proxy' && sample.inputEvents !== 0) {
    problems.push(
      `${sample.inputEvents} keydown and beforeinput events on a proxy step`
    );
  }
  if (problems.length > 0) {
    throw new Error(
      `Find ${label} did not run as named: ${problems.join('; ')}`
    );
  }
  if (
    sample.firstFrameMismatch &&
    options.rendering === 'complete' &&
    FIND_FIRST_FRAME_ACTIONS.has(action)
  ) {
    throw new Error(
      `Find ${label} painted stale highlights at the first frame after the step: ${sample.firstFrameMismatch}${describeKeyMisses(sample)}`
    );
  }
  assertFindState({
    actual: await callFindHarness<FindReadBack>(page, 'readBack'),
    expected: expectAfterFindStep(doc, action, lastIndex),
    label,
    rendering: options.rendering,
  });

  return { measured, sample };
}
