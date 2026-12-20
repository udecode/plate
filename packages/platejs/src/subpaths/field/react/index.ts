import {
  BaseFieldPlugin,
  type FieldAccess,
  type FieldRead,
} from '../../../features/field';
import {
  isFieldAuthoredInstalled,
  isFieldLockInstalled,
  readFieldWithAccess,
} from '../../../features/field/fieldCache.internal';
import {
  toReactPlugin,
  useEditor,
  useEditorSelector,
  usePluginStore,
} from '../../react';

export type { FieldAccess };

/** The field plugin for a React editor. */
export const FieldPlugin = toReactPlugin(BaseFieldPlugin);

const FIELD_DEPENDENCIES = Object.freeze([
  'properties',
  'structure',
  'replace',
  'records',
  'view',
] as const);
const FIELD_AUTHORED_DEPENDENCIES = Object.freeze([
  'document',
  'authored',
  'view',
] as const);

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
 * editor access state (`locked`, `waitsForReview`). Re-renders only when the
 * field, its problems, whether it applies, or its access state changed.
 */
export function useFieldRead(
  fieldId: string
): (FieldRead & FieldAccess) | null {
  const editor = useEditor();
  const fillRole = usePluginStore(BaseFieldPlugin, 'fillRole') ?? null;
  const watchAuthored =
    isFieldAuthoredInstalled(editor) &&
    (fillRole !== null || isFieldLockInstalled(editor));

  return useEditorSelector(
    editor,
    (current) => {
      const fromReader = readFieldWithAccess(current, fieldId);
      if (fromReader !== null) return fromReader;
      const fallback = current.plugin(BaseFieldPlugin).read.field(fieldId);
      return fallback
        ? { ...fallback, locked: false, waitsForReview: false }
        : null;
    },
    {
      dependsOn: watchAuthored
        ? FIELD_AUTHORED_DEPENDENCIES
        : FIELD_DEPENDENCIES,
      equalityFn: sameRead,
    }
  );
}
