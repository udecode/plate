import { performance } from 'node:perf_hooks';

import { GlobalRegistrator } from '@happy-dom/global-registrator';
import React from 'react';

import { checkF01 } from './trace-suite/check-f01-activity';
import { checkF02 } from './trace-suite/check-f02-readonly';
import { checkF03 } from './trace-suite/check-f03-ssr-hydration';
import { checkF04 } from './trace-suite/check-f04-mark-portals';
import { checkF05, checkF07 } from './trace-suite/check-f05-f07-hooks';
import { checkF06 } from './trace-suite/check-f06-hydration-pins';
import {
  type InvariantResult,
  type StoreTraceRecord,
  waitMicrotasks,
} from './trace-suite/helpers';

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

async function main() {
  const expectedReact = process.argv
    .find((a) => a.startsWith('--expected-react='))
    ?.slice('--expected-react='.length);
  if (expectedReact && React.version !== expectedReact) {
    const mismatchMsg = `React version mismatch: expected ${expectedReact}, resolved ${React.version}`;
    if (process.argv.includes('--json')) {
      process.stdout.write(
        `${JSON.stringify({
          elapsedMs: 0,
          error: mismatchMsg,
          pass: false,
          reactVersion: React.version,
          results: [],
          storeTraces: [],
        })}\n`
      );
    } else {
      console.error(`[plate-react-trace-suite] ${mismatchMsg}`);
    }
    process.exitCode = 1;
    return;
  }

  const traces: StoreTraceRecord[] = [];
  const checks: ReadonlyArray<{
    readonly fn: () => Promise<string> | string;
    readonly id: string;
    readonly name: string;
  }> = [
    {
      fn: () => checkF01(),
      id: 'F-01',
      name: 'Activity hide->reveal reviveEditorView + StrictMode double-mount cleanup',
    },
    {
      fn: () => checkF02(traces),
      id: 'F-02',
      name: 'NOOP_SUB / readOnly updates across concurrent transitions',
    },
    {
      fn: () => checkF03(),
      id: 'F-03',
      name: 'First-publication consistency (R-408) + StrictMode SSR hydration',
    },
    {
      fn: () => checkF04(traces),
      id: 'F-04',
      name: 'ReactMarkPortals flush-pushed sync (0 MutationObserver) + SSR getServerSnapshot',
    },
    {
      fn: () => checkF05(traces),
      id: 'F-05',
      name: 'usePluginState inline selector Object.is stability',
    },
    {
      fn: () => checkF06(),
      id: 'F-06',
      name: 'onSyncHoles notification + 5 pin classes + park/hydrate hysteresis',
    },
    {
      fn: () => checkF07(),
      id: 'F-07',
      name: 'useLiveNodePath SSR getServerSnapshot parity',
    },
  ];

  const results: InvariantResult[] = [];
  const suiteStart = performance.now();
  for (const check of checks) {
    const t0 = performance.now();
    try {
      const detail = await check.fn();
      await waitMicrotasks();
      results.push({
        detail,
        elapsedMs: Math.round(performance.now() - t0),
        id: check.id,
        name: check.name,
        pass: true,
      });
    } catch (error) {
      results.push({
        detail: error instanceof Error ? error.message : String(error),
        elapsedMs: Math.round(performance.now() - t0),
        id: check.id,
        name: check.name,
        pass: false,
      });
    }
  }

  const pass = results.every((r) => r.pass);
  const payload = {
    elapsedMs: Math.round(performance.now() - suiteStart),
    pass,
    reactVersion: React.version,
    results,
    storeTraces: traces,
  };

  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  } else {
    console.log(
      `[plate-react-trace-suite] React ${payload.reactVersion} (${payload.elapsedMs}ms): ${pass ? 'PASS' : 'FAIL'}`
    );
    for (const r of results) {
      console.log(
        `  ${r.pass ? 'PASS' : 'FAIL'} ${r.id} (${r.elapsedMs}ms) ${r.name}: ${r.detail}`
      );
    }
  }

  process.exitCode = pass ? 0 : 1;
}

await main();
