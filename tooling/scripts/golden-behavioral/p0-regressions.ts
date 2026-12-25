import { registerP0CoreCases } from './p0-core';
import { registerP0DomCases } from './p0-dom';
import { registerP0ReactPluginCases } from './p0-react-plugins';
import { registerP0SecurityCases } from './p0-security';
import type { RegisterP0Case } from './p0-shared';

export async function runVnextP0Regressions(): Promise<{
  readonly failed: string[];
  readonly passed: number;
}> {
  const cases: Array<{
    readonly fn: () => Promise<void> | void;
    readonly name: string;
  }> = [];
  const test: RegisterP0Case = (name, fn) => {
    cases.push({ fn, name });
  };

  registerP0SecurityCases(test);
  registerP0CoreCases(test);
  registerP0DomCases(test);
  registerP0ReactPluginCases(test);

  let passed = 0;
  const failed: string[] = [];
  for (const c of cases) {
    try {
      await c.fn();
      passed += 1;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      failed.push(`[p0-regression] ${c.name} -> ${msg}`);
    }
  }
  return { failed, passed };
}
