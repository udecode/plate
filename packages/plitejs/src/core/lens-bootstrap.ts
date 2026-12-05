import {
  composeLenses as composeLensesRaw,
  defineLens as defineLensRaw,
} from './lens';
import { registerLensRuntimeHost } from './lens-host';
import {
  areProjectedDocsEqual,
  diffProjectedDocuments,
  LensSession,
} from './lens-runtime';
import { wrapLensTransaction } from './lens-transaction';

let registered = false;

/** Register the lens runtime host idempotently so tree-shaking bundlers keep it when lenses are created. */
export const ensureLensRuntimeHost = (): void => {
  if (registered) return;
  registered = true;
  registerLensRuntimeHost({
    areProjectedDocsEqual,
    createLensSession: (owner, lens) => new LensSession(owner, lens),
    diffProjectedDocuments,
    wrapLensTransaction,
  });
};

ensureLensRuntimeHost();

/** Define a frozen, composable bidirectional editor view lens. */
export const defineLens: typeof defineLensRaw = (spec) => {
  ensureLensRuntimeHost();

  return defineLensRaw(spec);
};

/**
 * Compose two or more lenses monotonically from outer to inner: `inner` sees
 * only what `outer` exposes, and every write must satisfy both `inner` and `outer`.
 */
export const composeLenses: typeof composeLensesRaw = (
  outer,
  inner,
  ...rest
) => {
  ensureLensRuntimeHost();

  return composeLensesRaw(outer, inner, ...rest);
};
