import type { AnyEditor } from '../interfaces/editor';
import { V4_RECORD_META_SET, V4_REGISTER_SET } from './change/v4/types';
import { getCompiledEditorSchema } from './plugin-registry';
import { canonicalCompiledRecordSet } from './record-schema';
import { sha256HexSync } from './sha256';

/** Raised whenever either end changes how it rebases or judges a batch. */
export const SYNC_RULES = 12;

/**
 * Computes the canonical SHA-256 wire schema fingerprint for an editor's
 * compiled schema, document-scoped `#1` record contracts, and sync rules.
 */
export const computeEditorWireSchemaFingerprint = (
  editor: AnyEditor,
  rules: number = SYNC_RULES
): string => {
  const compiled = getCompiledEditorSchema(editor);
  const documentRecordSets = [...compiled.recordSets.entries()]
    .filter(([, spec]) => spec.scope !== 'session')
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, spec]) => [name, canonicalCompiledRecordSet(spec)] as const);

  return sha256HexSync(
    JSON.stringify({
      identity: editor.read.schema.identity(),
      recordContracts: Object.fromEntries(documentRecordSets),
      records: [
        ...new Set([
          ...documentRecordSets.map(([name]) => name),
          V4_RECORD_META_SET,
          V4_REGISTER_SET,
        ]),
      ].sort(),
      rules,
    })
  );
};
