import { definePlugin } from '../../core';
import { AuthoredPlugin } from '../plugin';
import type { AuthoredComparisonImportResult } from '../types';
import { planComparisonOps, semanticWordDiff } from './compare-ops';
import { proposeAuthoredComparison } from './propose-comparison';

/** Opt-in plugin exposing comparison diff-propose helpers on `AuthoredDiffProposePlugin`. */
export const AuthoredDiffProposePlugin =
  /*#__PURE__*/
  definePlugin({
    api: ({ editor }) => ({
      planComparisonOps,
      proposeComparison: (
        input: Readonly<{
          comparison?: unknown;
          data?: Readonly<Record<string, unknown>>;
          granularity?: 'block' | 'document';
          groupIds?: readonly string[];
        }>
      ): AuthoredComparisonImportResult =>
        proposeAuthoredComparison(editor, input),
      semanticWordDiff,
    }),
    dependencies: [AuthoredPlugin],
    key: 'authoredDiffPropose',
  });
