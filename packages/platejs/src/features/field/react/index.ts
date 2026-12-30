import {
  type FieldAccess,
  FieldPlugin,
  fieldRead,
  type FieldRead,
} from '../../../features/field';
import { readFieldWithAccess } from '../../../features/field/fieldCache.internal';
import { useEditorSelector, usePluginStore } from '../../../react';

export { type FieldAccess, FieldPlugin };

const sameRead = (
  a: (FieldRead & FieldAccess) | null,
  b: (FieldRead & FieldAccess) | null
): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.node === b.node &&
    a.applies === b.applies &&
    a.locked === b.locked &&
    a.waitsForReview === b.waitsForReview &&
    a.problems.length === b.problems.length &&
    a.problems.every((problem, index) => problem === b.problems[index]));

/**
 * Read the field with this id, its problems, whether it applies, and its live
 * editor access state (`locked`, `waitsForReview`).
 */
export function useFieldRead(
  fieldId: string
): (FieldRead & FieldAccess) | null {
  usePluginStore(FieldPlugin, 'fillRole');

  return useEditorSelector(
    (current): (FieldRead & FieldAccess) | null => {
      const fromReader = readFieldWithAccess(current, fieldId);
      if (fromReader !== null) return fromReader;
      const fallback = fieldRead(current, fieldId);
      return fallback
        ? { ...fallback, locked: false, waitsForReview: false }
        : null;
    },
    { equalityFn: sameRead }
  );
}
