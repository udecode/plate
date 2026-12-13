import type { AnyEditor as Editor } from '../interfaces/editor';
import { cloneFrozen } from './clone';
import {
  decodeMetaEntries,
  liftLegacySharedMetaRecord,
} from './persisted-document';
import type { RecordStore } from './record-store';
import { readSharedFieldFromRecords } from './state-field-runtime';
import {
  getStateFieldIdentityMap,
  getStateFieldMap,
  markStateFieldHydrated,
  resolveStateFieldInitial,
} from './state-fields';
import { getStateFieldRuntime } from './state-handles';

export const deserializeLocalAndLegacySharedMeta = (
  editor: Editor,
  meta: Readonly<Record<string, unknown>> | undefined,
  options: Readonly<{ markHydrated?: boolean }> = {}
): Readonly<{
  legacySharedMeta: Record<string, unknown>;
  localMeta: Record<string, unknown>;
}> => {
  const identityMap = getStateFieldIdentityMap(editor);
  const installed = getStateFieldMap(editor);
  const decoded = decodeMetaEntries(meta, identityMap, (_key, value) =>
    cloneFrozen(value)
  );
  const localMeta: Record<string, unknown> = {};
  const legacySharedMeta: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(decoded)) {
    const field = identityMap.get(key);
    const runtime = field ? getStateFieldRuntime(field) : undefined;

    if (runtime?.collab === 'shared') {
      legacySharedMeta[key] = value;
      if (options.markHydrated) markStateFieldHydrated(editor, key);
      continue;
    }

    if (value !== undefined) {
      localMeta[key] = value;
    }
    if (options.markHydrated && field) markStateFieldHydrated(editor, key);
  }

  for (const [key, field] of installed) {
    if (getStateFieldRuntime(field).collab === 'shared') {
      if (options.markHydrated) markStateFieldHydrated(editor, key);
      continue;
    }
    if (Object.hasOwn(localMeta, key)) continue;
    const initial = resolveStateFieldInitial(field);

    if (initial !== undefined) localMeta[key] = cloneFrozen(initial);
    if (options.markHydrated) markStateFieldHydrated(editor, key);
  }

  return { legacySharedMeta, localMeta };
};

export const migrateLegacySharedMetaToRecords = (
  editor: Editor,
  records: RecordStore,
  legacySharedMeta: Readonly<Record<string, unknown>>
): RecordStore => {
  const identityMap = getStateFieldIdentityMap(editor);
  let nextRecords = records;

  for (const [key, value] of Object.entries(legacySharedMeta)) {
    const field = identityMap.get(key);

    if (!field) continue;
    const runtime = getStateFieldRuntime(field);

    if (runtime.collab !== 'shared') continue;
    const fromRecords = readSharedFieldFromRecords(field, nextRecords);
    if (fromRecords.found || fromRecords.hasRaw) continue;

    nextRecords = liftLegacySharedMetaRecord(nextRecords, field, value);
  }

  return nextRecords;
};
