import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import type { EditorDocumentValue } from 'platejs';

export type Violation = Readonly<{
  caseId: string;
  detail: string;
  fix: string;
  law: string;
}>;

export type InvariantCheckFn = (
  law: string,
  caseId: string,
  condition: boolean,
  detail: string,
  fix: string
) => void;

export const createInvariantRunner = (caseFilter: string | null) => {
  const violations: Violation[] = [];
  const lawCounts = new Map<string, number>();

  const check: InvariantCheckFn = (law, caseId, condition, detail, fix) => {
    if (
      caseFilter &&
      !caseId.includes(caseFilter) &&
      !law.includes(caseFilter)
    ) {
      return;
    }
    lawCounts.set(law, (lawCounts.get(law) ?? 0) + 1);
    if (!condition) {
      violations.push({ caseId, detail, fix, law });
    }
  };

  return { check, lawCounts, violations };
};

export const makeDoc = (text: string, id = 'p1'): EditorDocumentValue => ({
  children: [{ children: [{ text }], id, type: 'paragraph' }],
});

export const makeRng = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

export const collectTsFiles = (
  dir: string,
  opts: Readonly<{ includeTests?: boolean }> = {}
): readonly string[] => {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = resolve(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'registry') {
          continue;
        }
        walk(abs);
        continue;
      }
      if (!/\.[cm]?[jt]sx?$/u.test(entry.name)) continue;
      if (
        !opts.includeTests &&
        /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(entry.name)
      ) {
        continue;
      }
      results.push(abs);
    }
  };
  walk(dir);
  return results.sort();
};

const FAILURE_LINE_RE =
  /(?:error:|Error:|FAIL|\(fail\)|AssertionError|Cannot find|Expected:|Received:)/u;

export const summarizeCommandFailure = (
  output: string,
  errorMessage?: string
): string => {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const errorLines = lines.filter((line) => FAILURE_LINE_RE.test(line));
  const tailLines = lines.slice(-6);
  const combined = [...new Set([...errorLines.slice(0, 6), ...tailLines])];
  if (errorMessage) combined.unshift(errorMessage);
  return combined.join(' | ');
};
