import type { AnyEditor } from '../interfaces/editor';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import { V4_RECORD_META_SET, V4_REGISTER_SET } from './change/v4/types';
import { getCompiledEditorSchema } from './plugin-registry';
import { canonicalCompiledRecordSet } from './record-schema';
import { canonicalJson } from './schema-compiler/canonical';
import { sha256HexSync } from './sha256';

/** Raised whenever either end changes how it rebases or judges a batch. */
export const SYNC_RULES = 12;

const hashWireSchemaPayload = (
  editor: AnyEditor,
  identity: unknown,
  rules: number
): string => {
  const compiled = getCompiledEditorSchema(editor);
  const documentRecordSets = [...compiled.recordSets.entries()]
    .filter(([, spec]) => spec.scope !== 'session')
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, spec]) => [name, canonicalCompiledRecordSet(spec)] as const);

  return sha256HexSync(
    JSON.stringify({
      identity,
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

/**
 * Computes the canonical SHA-256 wire schema fingerprint for an editor's
 * compiled schema, document-scoped `#1` record contracts, and sync rules.
 */
export const computeEditorWireSchemaFingerprint = (
  editor: AnyEditor,
  rules: number = SYNC_RULES
): string =>
  hashWireSchemaPayload(
    editor,
    canonicalJson(editor.read.schema.identity()),
    rules
  );

/**
 * Computes the non-canonical wire schema hash emitted before `78893fac2a`
 * restored alphabetical key order in `readSchemaIdentity` (`fingerprint` last
 * instead of first) so `SyncServer` can promote affected rooms in place.
 *
 * @internal
 */
export const computeLegacyIdentityKeyOrderWireSchemaFingerprint = (
  editor: AnyEditor,
  rules: number = SYNC_RULES
): string => {
  const identity: EditorSchemaIdentity = editor.read.schema.identity();
  const legacyIdentity =
    identity.kind === 'derived'
      ? {
          kind: 'derived' as const,
          fingerprint: identity.fingerprint,
        }
      : {
          id: identity.id,
          kind: 'named' as const,
          version: identity.version,
          fingerprint: identity.fingerprint,
        };

  return hashWireSchemaPayload(editor, legacyIdentity, rules);
};
