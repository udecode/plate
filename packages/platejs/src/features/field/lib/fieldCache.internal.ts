import {
  getActiveEditorTransaction,
  getActiveEditorUpdateId,
  getInternalEditorRuntimeOwner,
  getMutationVersion,
  getSnapshotVersion,
  readShownDocument,
  type RuntimeAnyEditor,
} from '../../../facade';
import { BaseLockPlugin } from '../../lock';
import type { FieldElement, FieldRead } from './BaseFieldPlugin';
import {
  fieldLinks,
  indexFieldNames,
  type NameIndex,
} from './fieldRules.internal';

/** Live editor access flags for one field chip. */
export type FieldAccess = Readonly<{
  /** True when the field sits inside a locked block or root. */
  locked: boolean;
  /**
   * True when an authored pending review mark blocks filling this field's
   * value (a pending format suggestion on `value`, or a pending deletion of
   * the field or an ancestor block).
   */
  waitsForReview: boolean;
}>;

const shared = new WeakMap<
  object,
  Readonly<{ links: ReturnType<typeof fieldLinks>; version?: number }>
>();

const linksOf = (key: object, version?: number) => {
  const kept = shared.get(key);

  if (kept && kept.version === version) return kept.links;

  const links = fieldLinks();

  shared.set(key, { links, version });

  return links;
};

export const sharedFieldLinks = (editor: RuntimeAnyEditor) => {
  const shown = readShownDocument(editor);

  if (shown) return linksOf(shown);

  const active = getActiveEditorTransaction(editor);
  const owner = getInternalEditorRuntimeOwner(editor);

  if (active) return linksOf(active, getMutationVersion(owner));
  if (getActiveEditorUpdateId(editor)) return fieldLinks();

  return linksOf(owner, getSnapshotVersion(owner));
};

const nameIndexes = new WeakMap<
  object,
  Readonly<{ index: NameIndex; version?: number }>
>();

export const sharedFieldNames = (
  editor: RuntimeAnyEditor,
  fields: () => readonly FieldElement[]
) => {
  const shown = readShownDocument(editor);
  const owner = getInternalEditorRuntimeOwner(editor);
  const key = shown ?? owner;
  const version = shown ? undefined : getSnapshotVersion(owner);
  const kept = nameIndexes.get(key);

  if (kept && kept.version === version) return kept.index;

  const index = indexFieldNames(fields());

  nameIndexes.set(key, { index, version });

  return index;
};

export const holdsFieldNames = (editor: RuntimeAnyEditor) => {
  const owner = getInternalEditorRuntimeOwner(editor);

  return nameIndexes.get(owner)?.version === getSnapshotVersion(owner);
};

export const carryFieldNames = (
  editor: RuntimeAnyEditor,
  from: number,
  to: number
) => {
  const owner = getInternalEditorRuntimeOwner(editor);
  const kept = nameIndexes.get(owner);

  if (kept?.version === from) {
    nameIndexes.set(owner, { index: kept.index, version: to });
  }
};

export const dropFieldNames = (editor: RuntimeAnyEditor, from: number) => {
  const owner = getInternalEditorRuntimeOwner(editor);

  if (nameIndexes.get(owner)?.version === from) nameIndexes.delete(owner);
};

type AccessCollector = {
  access: FieldAccess | null;
};

let activeAccessCollector: AccessCollector | null = null;

export const wantsFieldAccess = () => activeAccessCollector !== null;

export const recordFieldAccess = (access: FieldAccess) => {
  if (activeAccessCollector) activeAccessCollector.access = access;
};

export const isFieldLockInstalled = (editor: RuntimeAnyEditor): boolean =>
  editor.plugin(BaseLockPlugin).installed;

export const readWithFieldAccess = (
  readField: () => FieldRead | null
): (FieldRead & FieldAccess) | null => {
  const previous = activeAccessCollector;
  const collector: AccessCollector = { access: null };

  activeAccessCollector = collector;

  try {
    const field = readField();

    if (!field) return null;

    return {
      ...field,
      locked: collector.access?.locked ?? false,
      waitsForReview: collector.access?.waitsForReview ?? false,
    };
  } finally {
    activeAccessCollector = previous;
  }
};
