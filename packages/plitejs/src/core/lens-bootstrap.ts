import type { AnyEditor as Editor } from '../interfaces/editor';
import type { EditorLens } from '../interfaces/lens';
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

/**
 * A session projects the owner's commits through one lens and holds nothing
 * else, so every view over the same lens shares it and projects each commit
 * once.
 */
const SESSIONS = new WeakMap<Editor, WeakMap<EditorLens, LensSession>>();

const lensSessionOf = (owner: Editor, lens: EditorLens) => {
  let byLens = SESSIONS.get(owner);

  if (!byLens) {
    byLens = new WeakMap();
    SESSIONS.set(owner, byLens);
  }

  let session = byLens.get(lens);

  if (!session) {
    session = new LensSession(owner, lens);
    byLens.set(lens, session);
  }

  return session;
};

/** Register the lens runtime host idempotently so tree-shaking bundlers keep it when lenses are created. */
export const ensureLensRuntimeHost = (): void => {
  if (registered) return;
  registered = true;
  registerLensRuntimeHost({
    areProjectedDocsEqual,
    lensSessionOf,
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
