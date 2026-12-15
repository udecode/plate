import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  createEditor,
  createKit,
  definePlugin,
  type DocumentValue,
} from '../../../packages/platejs/src/vnext/core/index';
import { ParagraphPlugin } from '../../../packages/platejs/src/vnext/features/basic/index';
import {
  createSyncCapability,
  type E2EECipher,
  type SyncControllerApi,
} from '../../../packages/platejs/src/vnext/sync/index';

export interface TestCaseResult {
  readonly error?: string;
  readonly name: string;
  readonly passed: boolean;
}

export interface SuiteReport {
  readonly cases: readonly TestCaseResult[];
  readonly executed: number;
  readonly expected: number;
  readonly failed: number;
  readonly passed: boolean;
  readonly reportPath: string;
  readonly skipped: number;
  readonly suite: string;
}

export type SuiteCases = ReadonlyArray<
  readonly [string, () => void | Promise<void>]
>;

export function must<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

export function p(text: string, props: Record<string, unknown> = {}) {
  return {
    children: [{ text }],
    type: 'paragraph',
    ...props,
  };
}

export function textOf(value: DocumentValue): string {
  return value.children
    .map((b) =>
      'children' in b
        ? b.children.map((c) => ('text' in c ? c.text : '')).join('')
        : ''
    )
    .join('\n');
}

export function makeClient(
  initial: DocumentValue,
  opts: {
    readonly actorId?: string;
    readonly cipher?: E2EECipher;
    readonly readOnly?: boolean;
  } = {}
) {
  const cap = createSyncCapability(opts);
  const plugin = definePlugin({
    capabilities: [cap],
    key: `sync-${opts.actorId ?? 'anon'}`,
  });
  const editor = createEditor(createKit([ParagraphPlugin, plugin]), initial);
  const sess = editor.getSession();
  const inst = sess.capabilityInstances.get(cap.id);
  const sync = inst?.api as SyncControllerApi;
  if (!sync) throw new Error('Sync capability API missing');
  return { cap, editor, sync };
}

export function makeRng(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return s;
  };
  return {
    bool: () => (next() & 1) === 1,
    int: (max: number) => (max <= 0 ? 0 : next() % max),
  };
}

export async function runSuite(
  cwd: string,
  suite: string,
  cases: SuiteCases
): Promise<SuiteReport> {
  const reportsDir = resolve(cwd, '.tmp/vnext-m2-reports');
  mkdirSync(reportsDir, { recursive: true });

  const results: TestCaseResult[] = [];
  let failed = 0;

  for (const [name, fn] of cases) {
    try {
      await fn();
      results.push({ name, passed: true });
    } catch (error) {
      failed += 1;
      results.push({
        error:
          error instanceof Error ? error.stack || error.message : String(error),
        name,
        passed: false,
      });
    }
  }

  const reportPath = resolve(reportsDir, `${suite}.json`);
  const report: SuiteReport = {
    cases: results,
    executed: results.length,
    expected: cases.length,
    failed,
    passed: failed === 0 && results.length === cases.length,
    reportPath,
    skipped: 0,
    suite,
  };
  writeFileSync(reportPath, JSON.stringify(report, null, 2));

  if (report.passed) {
    console.log(
      `[M2 Suite OK] ${suite}: ${report.executed}/${report.expected} passed`
    );
  } else {
    console.error(
      `[M2 Suite FAILED] ${suite}: ${report.executed - report.failed}/${report.expected} passed`
    );
    for (const c of results.filter((r) => !r.passed)) {
      console.error(`  FAIL ${c.name}: ${c.error}`);
    }
  }
  return report;
}
