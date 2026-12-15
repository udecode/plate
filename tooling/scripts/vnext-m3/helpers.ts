import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type {
  Descendant,
  DocumentValue,
} from '../../../packages/platejs/src/vnext/core/index';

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

export function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

export function p(text: string, props: Record<string, unknown> = {}) {
  return {
    children: [{ text }],
    type: 'paragraph',
    ...props,
  };
}

export function textOf(value: Pick<DocumentValue, 'children'>): string {
  const walk = (node: Descendant): string => {
    if ('text' in node && typeof node.text === 'string') return node.text;
    if ('children' in node && Array.isArray(node.children)) {
      return node.children.map(walk).join('');
    }
    return '';
  };
  return value.children.map(walk).join('\n');
}

export async function runSuite(
  cwd: string,
  suite: string,
  cases: SuiteCases
): Promise<SuiteReport> {
  const reportsDir = resolve(cwd, '.tmp/vnext-m3-reports');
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

  const reportPath = `.tmp/vnext-m3-reports/${suite}.json`;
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

  writeFileSync(resolve(cwd, reportPath), JSON.stringify(report, null, 2));
  console.log(
    `[M3 ${suite}] ${report.passed ? 'PASSED' : 'FAILED'} (${report.executed - report.failed}/${report.expected})`
  );
  for (const item of results) {
    if (!item.passed) {
      console.error(`  FAIL ${item.name}: ${item.error}`);
    }
  }
  return report;
}
