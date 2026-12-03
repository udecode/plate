import { registerLensRuntimeHost } from './lens-host';
import {
  areProjectedDocsEqual,
  diffProjectedDocuments,
  LensSession,
} from './lens-runtime';
import { wrapLensTransaction } from './lens-transaction';

registerLensRuntimeHost({
  areProjectedDocsEqual,
  createLensSession: (owner, lens) => new LensSession(owner, lens),
  diffProjectedDocuments,
  wrapLensTransaction,
});
